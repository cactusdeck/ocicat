import {
	ListNotificationsQuery,
	MarkNotificationsInput,
	NOTIFICATION_KINDS,
	type NotificationDTO,
	NotificationKind,
	type NotificationPageDTO,
	OcicatError,
} from "@ocicat/shared";
import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	notifications,
	projects,
	statuses,
	subscriptions,
	taskAssignees,
	tasks,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import {
	type AccessMemo,
	assertCan,
	assertTokenMayWrite,
	can,
	createAccessMemo,
} from "../policy";
import { fromBase64Url, toBase64Url } from "./cursor";
import { newOrderedId } from "./events";
import { mailReady } from "./mail";
import { queueNotices } from "./mailOutbox";
import { toProjectBriefDTO } from "./mappers";
import { wantsMail } from "./notifyPrefs";
import { type ProjectRow, readableProjectIds } from "./projects";
import { actorIdOf, announce, taskRef } from "./realtime";
import type { TaskRow } from "./taskReads";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

/** The same person assigned again by the same author within this time, unread, is one notice. */
export const ASSIGNED_DEDUP_WINDOW_MS = 10 * 60_000;

const asUser = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
});

/** Only kinds the shared schema knows are ever read or counted. */
const KNOWN_KINDS = [...NOTIFICATION_KINDS];

/**
 * Unread notices of `userId` in the workspace whose task is live and lives in
 * one of `projectIds` (the projects the person can read). One query.
 */
async function countUnreadIn(
	db: DbOrTx,
	userId: string,
	workspaceId: string,
	projectIds: string[],
): Promise<number> {
	if (projectIds.length === 0) return 0;
	const [row] = await db
		.select({ n: count() })
		.from(notifications)
		.innerJoin(tasks, eq(tasks.id, notifications.taskId))
		.where(
			and(
				eq(notifications.userId, userId),
				eq(notifications.workspaceId, workspaceId),
				isNull(notifications.readAt),
				inArray(notifications.kind, KNOWN_KINDS),
				isNull(tasks.deletedAt),
				inArray(tasks.projectId, projectIds),
			),
		);
	return Number(row?.n ?? 0);
}

/**
 * Unread count in two steps (R9): the projects the person can read now
 * (archived included), then one `count` over those. Works on `db` or a `tx`.
 */
async function unreadOf(
	ctx: Ctx,
	db: DbOrTx,
	userId: string,
	workspaceId: string,
	/** Whose reading rights count: the person's own unless a token narrows them. */
	reader: Actor = asUser(userId),
): Promise<number> {
	const ids = await readableProjectIds(ctx, reader, workspaceId, db);
	return countUnreadIn(db, userId, workspaceId, ids);
}

/**
 * The access facts of the people one call tells something
 * (`workspaceId:userId` → memo), shared by all its notices. Only for a call
 * that changes no access; never kept past it.
 */
export type RecipientMemos = Map<string, AccessMemo>;

export interface NewNotice {
	userId: string;
	kind: NotificationKind;
	commentId?: string | null;
}

/**
 * Creates the notices a change causes, INSIDE the transaction of that change.
 * Never for the author; only for people who can read the project right now;
 * one per person (first wins); an `assigned` notice is skipped when the same
 * author assigned the same person on this task in the last 10 minutes and it
 * is still unread. Each person gets a targeted `notification` live event with
 * their new unread count (computed after the insert, same transaction), and
 * the notice is queued for mail when the person wants that kind by mail.
 */
export async function createNotifications(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id">,
	project: ProjectRow,
	notices: NewNotice[],
	recipients: RecipientMemos = new Map(),
): Promise<void> {
	await createTaskNotices(
		ctx,
		tx,
		actor,
		[{ task, project, notices }],
		recipients,
	);
}

/** The notices one task of a change causes. */
export interface TaskNotices {
	task: Pick<TaskRow, "id">;
	project: ProjectRow;
	notices: NewNotice[];
}

/** Ids of a list in pieces small enough for one `inArray`. */
const pieces = <T>(items: T[], size = 500): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

/**
 * `createNotifications` for the tasks of one change (a bulk update) in one
 * pass, with the same rules per task: one read of the recent `assigned`
 * notices, one insert, one mail queueing, one unread count and one live event
 * per person (with their final count), whatever the number of tasks.
 */
async function createTaskNotices(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	items: TaskNotices[],
	recipients: RecipientMemos,
): Promise<void> {
	const authorId = actorIdOf(actor);
	for (const item of items)
		for (const n of item.notices) parseInput(NotificationKind, n.kind);
	// Who may read which project, as found during this pass.
	const readable = new Map<string, boolean>();
	const mayRead = async (
		workspaceId: string,
		projectId: string,
		userId: string,
	): Promise<boolean> => {
		const key = `${projectId}:${userId}`;
		let ok = readable.get(key);
		if (ok === undefined) {
			const memoKey = `${workspaceId}:${userId}`;
			let memo = recipients.get(memoKey);
			if (!memo) {
				memo = createAccessMemo(ctx, asUser(userId), workspaceId, tx);
				recipients.set(memoKey, memo);
			}
			ok = await can(
				ctx,
				asUser(userId),
				"project.read",
				{ type: "project", workspaceId, projectId },
				tx,
				memo,
			);
			readable.set(key, ok);
		}
		return ok;
	};
	const allowed: { item: TaskNotices; notice: NewNotice }[] = [];
	for (const item of items) {
		const seen = new Set<string>();
		for (const n of item.notices) {
			if (n.userId === authorId || seen.has(n.userId)) continue;
			seen.add(n.userId);
			if (await mayRead(item.project.workspaceId, item.project.id, n.userId))
				allowed.push({ item, notice: n });
		}
	}
	const now = ctx.now();
	const assigned = allowed.filter((a) => a.notice.kind === "assigned");
	// `taskId:userId` of the `assigned` notices this one would repeat.
	const dup = new Set<string>();
	if (assigned.length > 0) {
		const userIds = [...new Set(assigned.map((a) => a.notice.userId))];
		const taskIds = [...new Set(assigned.map((a) => a.item.task.id))];
		for (const some of pieces(taskIds)) {
			const recent = await tx
				.select({ taskId: notifications.taskId, userId: notifications.userId })
				.from(notifications)
				.where(
					and(
						inArray(notifications.taskId, some),
						eq(notifications.kind, "assigned"),
						authorId === null
							? isNull(notifications.actorId)
							: eq(notifications.actorId, authorId),
						isNull(notifications.readAt),
						gt(notifications.createdAt, now - ASSIGNED_DEDUP_WINDOW_MS),
						inArray(notifications.userId, userIds),
					),
				);
			for (const r of recent) dup.add(`${r.taskId}:${r.userId}`);
		}
	}
	const rows: (typeof notifications.$inferInsert & {
		id: string;
		userId: string;
		workspaceId: string;
		kind: NotificationKind;
	})[] = [];
	for (const { item, notice: n } of allowed) {
		if (n.kind === "assigned") {
			const key = `${item.task.id}:${n.userId}`;
			if (dup.has(key)) continue;
			// The same task twice in one pass: its second `assigned` repeats the first.
			dup.add(key);
		}
		rows.push({
			id: newOrderedId(ctx),
			userId: n.userId,
			workspaceId: item.project.workspaceId,
			taskId: item.task.id,
			commentId: n.commentId ?? null,
			actorId: authorId,
			kind: n.kind,
			createdAt: now,
			readAt: null,
		});
	}
	if (rows.length === 0) return;
	for (const some of pieces(rows)) await tx.insert(notifications).values(some);
	await queueNoticeMail(ctx, tx, rows);
	// One count and one live event per person and workspace, after every insert.
	const told = new Map<string, Set<string>>();
	for (const r of rows) {
		const people = told.get(r.workspaceId) ?? new Set<string>();
		people.add(r.userId);
		told.set(r.workspaceId, people);
	}
	for (const [workspaceId, people] of told) {
		const unread = await unreadForMany(tx, workspaceId, [...people], (p, u) =>
			mayRead(workspaceId, p, u),
		);
		for (const userId of people)
			announce(
				tx,
				{
					type: "notification",
					workspaceId,
					unread: unread.get(userId) ?? 0,
				},
				userId,
			);
	}
}

/**
 * Queues the mail of the notices just created, for each person who has mail
 * on for that kind and a verified address. Only references are queued; the
 * mail is written (and re-checked) when it is sent. Nothing without mail.
 */
async function queueNoticeMail(
	ctx: Ctx,
	tx: Tx,
	rows: { id: string; userId: string; kind: NotificationKind }[],
): Promise<void> {
	if (!(await mailReady(ctx, tx))) return;
	const people = [];
	for (const some of pieces([...new Set(rows.map((r) => r.userId))]))
		people.push(
			...(await tx
				.select({
					id: users.id,
					kind: users.kind,
					email: users.email,
					emailVerifiedAt: users.emailVerifiedAt,
					disabledAt: users.disabledAt,
					notifyPrefs: users.notifyPrefs,
				})
				.from(users)
				.where(inArray(users.id, some))),
		);
	const byId = new Map(people.map((p) => [p.id, p]));
	const mail = new Map<string, string[]>();
	for (const row of rows) {
		const p = byId.get(row.userId);
		if (
			p?.kind === "person" &&
			p.email !== null &&
			p.emailVerifiedAt !== null &&
			p.disabledAt === null &&
			wantsMail(p, row.kind)
		)
			mail.set(row.userId, [...(mail.get(row.userId) ?? []), row.id]);
	}
	await queueNotices(ctx, tx, mail);
}

/**
 * Unread counts for several people of one workspace in ONE grouped query
 * (per 500 people), with the same rule as `unreadCount` (live tasks of
 * projects the person can read, archived included). `mayRead` answers for
 * each project that holds unread notices of a person.
 */
async function unreadForMany(
	tx: Tx,
	workspaceId: string,
	userIds: string[],
	mayRead: (projectId: string, userId: string) => Promise<boolean>,
): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	for (const some of pieces(userIds)) {
		const rows = await tx
			.select({
				userId: notifications.userId,
				projectId: tasks.projectId,
				n: count(),
			})
			.from(notifications)
			.innerJoin(tasks, eq(tasks.id, notifications.taskId))
			.where(
				and(
					inArray(notifications.userId, some),
					eq(notifications.workspaceId, workspaceId),
					isNull(notifications.readAt),
					inArray(notifications.kind, KNOWN_KINDS),
					isNull(tasks.deletedAt),
				),
			)
			.groupBy(notifications.userId, tasks.projectId);
		for (const r of rows)
			if (await mayRead(r.projectId, r.userId))
				out.set(r.userId, (out.get(r.userId) ?? 0) + Number(r.n));
	}
	return out;
}

/**
 * The `subscriptions` rows of tasks, by task: who follows each by hand (or
 * automatically) and who muted it. One read per 500 tasks.
 */
async function taskSubscriptions(
	tx: Tx,
	taskIds: string[],
): Promise<Map<string, Map<string, "following" | "muted">>> {
	const out = new Map<string, Map<string, "following" | "muted">>();
	for (const some of pieces([...new Set(taskIds)])) {
		const rows = await tx
			.select({
				taskId: subscriptions.targetId,
				userId: subscriptions.userId,
				state: subscriptions.state,
			})
			.from(subscriptions)
			.where(
				and(
					eq(subscriptions.targetType, "task"),
					inArray(subscriptions.targetId, some),
				),
			)
			.orderBy(asc(subscriptions.targetId), asc(subscriptions.userId));
		for (const r of rows) {
			const subs = out.get(r.taskId) ?? new Map();
			subs.set(r.userId, r.state);
			out.set(r.taskId, subs);
		}
	}
	return out;
}

/**
 * Followers of tasks, by task: assignees + creator + following − muted, with
 * the `subscriptions` rows of each (`taskSubscriptions`). One read of the
 * assignees per 500 tasks.
 */
async function followersOf(
	tx: Tx,
	tasksOf: Pick<TaskRow, "id" | "createdBy">[],
	subsOf: Map<string, Map<string, "following" | "muted">>,
): Promise<Map<string, Set<string>>> {
	const out = new Map<string, Set<string>>();
	for (const t of tasksOf) out.set(t.id, new Set());
	for (const some of pieces([...out.keys()])) {
		const rows = await tx
			.select({ taskId: taskAssignees.taskId, userId: taskAssignees.userId })
			.from(taskAssignees)
			.where(inArray(taskAssignees.taskId, some))
			.orderBy(asc(taskAssignees.taskId), asc(taskAssignees.userId));
		for (const r of rows) out.get(r.taskId)?.add(r.userId);
	}
	for (const t of tasksOf) {
		const ids = out.get(t.id) ?? new Set<string>();
		if (t.createdBy) ids.add(t.createdBy);
		for (const [userId, state] of subsOf.get(t.id) ?? [])
			if (state === "following") ids.add(userId);
			else ids.delete(userId);
		out.set(t.id, ids);
	}
	return out;
}

/**
 * Who follows a task (`comment` and `status`): its assignees, its creator and
 * who follows it, minus who muted it.
 */
export async function taskFollowerIds(
	tx: Tx,
	task: Pick<TaskRow, "id" | "createdBy">,
): Promise<string[]> {
	const followers = await followersOf(
		tx,
		[task],
		await taskSubscriptions(tx, [task.id]),
	);
	return [...(followers.get(task.id) ?? [])];
}

/** Who follows a project (`created` and `status` of all its tasks). */
export async function projectFollowerIds(
	tx: Tx,
	projectId: string,
): Promise<string[]> {
	const rows = await tx
		.select({ userId: subscriptions.userId })
		.from(subscriptions)
		.where(
			and(
				eq(subscriptions.targetType, "project"),
				eq(subscriptions.targetId, projectId),
				eq(subscriptions.state, "following"),
			),
		);
	return rows.map((r) => r.userId);
}

/**
 * The notices of a new task, in one call so a person gets one of them:
 * `assigned` for its assignees, then `created` for the followers of its
 * project.
 */
export async function notifyCreated(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id">,
	project: ProjectRow,
	assigneeIds: string[],
): Promise<void> {
	await createNotifications(ctx, tx, actor, task, project, [
		...assigneeIds.map((userId) => ({ userId, kind: "assigned" as const })),
		...(await projectFollowerIds(tx, project.id)).map((userId) => ({
			userId,
			kind: "created" as const,
		})),
	]);
}

/** What one task of an update tells (see `notifyTaskUpdates`). */
export interface TaskUpdateNotices {
	/** The task after the change. */
	task: Pick<TaskRow, "id" | "createdBy">;
	project: ProjectRow;
	/** People just assigned. */
	added: string[];
	/** The category the task entered, if its status changed. */
	category: string | null;
}

/**
 * The notices of the tasks of one update (call after the changes are
 * written), in one pass: per task, `assigned` for the people just added and,
 * when it entered a `done` or `canceled` category, `status` for its followers
 * and for the followers of its project who did not mute it (the people just
 * assigned are told that instead). Followers of all the tasks are read at once.
 */
export async function notifyTaskUpdates(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	updates: TaskUpdateNotices[],
	recipients: RecipientMemos = new Map(),
): Promise<void> {
	const closed = updates.filter(
		(u) => u.category === "done" || u.category === "canceled",
	);
	const subsOf = await taskSubscriptions(
		tx,
		closed.map((u) => u.task.id),
	);
	const followers = await followersOf(
		tx,
		closed.map((u) => u.task),
		subsOf,
	);
	const projectFollowers = new Map<string, string[]>();
	for (const u of closed)
		if (!projectFollowers.has(u.project.id))
			projectFollowers.set(
				u.project.id,
				await projectFollowerIds(tx, u.project.id),
			);
	const items: TaskNotices[] = [];
	for (const u of updates) {
		const notices: NewNotice[] = u.added.map((userId) => ({
			userId,
			kind: "assigned" as const,
		}));
		if (u.category === "done" || u.category === "canceled") {
			const subs = subsOf.get(u.task.id);
			const ids = followers.get(u.task.id) ?? new Set<string>();
			for (const userId of projectFollowers.get(u.project.id) ?? [])
				if (subs?.get(userId) !== "muted") ids.add(userId);
			const skip = new Set(u.added);
			for (const userId of ids)
				if (!skip.has(userId)) notices.push({ userId, kind: "status" });
		}
		if (notices.length > 0)
			items.push({ task: u.task, project: u.project, notices });
	}
	await createTaskNotices(ctx, tx, actor, items, recipients);
}

/**
 * `status` for the followers of a task that just entered a `done` or
 * `canceled` category (call after the change is written), and for the
 * followers of its project who did not mute the task.
 */
export async function notifyStatusChange(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id" | "createdBy">,
	project: ProjectRow,
	category: string,
): Promise<void> {
	await notifyTaskUpdates(ctx, tx, actor, [
		{ task, project, added: [], category },
	]);
}

/**
 * `mention` for the mentions a comment ADDS (all of them on create, only the
 * new ones on edit). With `created`, the followers of the task who were not
 * mentioned get a `comment` notice (a mention wins over a comment).
 */
export async function notifyComment(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id" | "createdBy">,
	project: ProjectRow,
	commentId: string,
	newMentionIds: string[],
	created: boolean,
): Promise<void> {
	const notices: NewNotice[] = newMentionIds.map((userId) => ({
		userId,
		kind: "mention",
		commentId,
	}));
	if (created) {
		const mentioned = new Set(newMentionIds);
		for (const userId of await taskFollowerIds(tx, task))
			if (!mentioned.has(userId))
				notices.push({ userId, kind: "comment", commentId });
	}
	await createNotifications(ctx, tx, actor, task, project, notices);
}

const CURSOR_ERROR = () =>
	new OcicatError(
		"validation",
		{ es: "El cursor no es válido", en: "The cursor is not valid" },
		{ field: "cursor" },
	);

function decodeCursor(cursor: string): string {
	try {
		const id = fromBase64Url(cursor);
		if (id.length > 0) return id;
	} catch {
		// falls through to the error below
	}
	throw CURSOR_ERROR();
}

async function loadScope(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	db: DbOrTx,
) {
	const ws = await resolveWorkspace(db, workspace);
	await assertCan(
		ctx,
		actor,
		"workspace.read",
		{ type: "workspace", workspaceId: ws.id },
		db,
	);
	const me = await requireUser(db, actor);
	return { ws, me };
}

export async function listNotifications(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	query: ListNotificationsQuery | Record<string, unknown>,
): Promise<NotificationPageDTO> {
	const q = parseInput(ListNotificationsQuery, query);
	const { ws, me } = await loadScope(ctx, actor, workspace, ctx.db);
	const readable = await readableProjectIds(ctx, actor, ws.id);
	// A token lists only the notices of the projects it can read (as it marks them).
	const tokenLimited = actor.kind === "user" && actor.token !== undefined;
	// Nothing unread can be shown or counted without a readable project.
	if ((q.unread || tokenLimited) && readable.length === 0)
		return { items: [], unread: 0, nextCursor: null };
	const visible = new Set(readable);
	const rows = await ctx.db
		.select({
			n: notifications,
			taskId: tasks.id,
			number: tasks.number,
			title: tasks.title,
			deletedAt: tasks.deletedAt,
			statusCategory: statuses.category,
			project: projects,
			actorId: users.id,
			actorName: users.name,
			actorAvatar: users.avatarUrl,
			actorDisabledAt: users.disabledAt,
		})
		.from(notifications)
		.leftJoin(tasks, eq(tasks.id, notifications.taskId))
		.leftJoin(projects, eq(projects.id, tasks.projectId))
		.leftJoin(statuses, eq(statuses.id, tasks.statusId))
		.leftJoin(users, eq(users.id, notifications.actorId))
		.where(
			and(
				eq(notifications.userId, me.id),
				eq(notifications.workspaceId, ws.id),
				inArray(notifications.kind, KNOWN_KINDS),
				q.cursor ? lt(notifications.id, decodeCursor(q.cursor)) : undefined,
				// Unread list = exactly what the counter counts.
				q.unread
					? and(
							isNull(notifications.readAt),
							isNull(tasks.deletedAt),
							inArray(tasks.projectId, readable),
						)
					: tokenLimited
						? inArray(tasks.projectId, readable)
						: undefined,
			),
		)
		.orderBy(desc(notifications.id))
		.limit(q.limit + 1);
	const page = rows.slice(0, q.limit);
	const items: NotificationDTO[] = page.map((r) => {
		const live =
			r.taskId !== null &&
			r.deletedAt === null &&
			r.project !== null &&
			visible.has(r.project.id);
		return {
			id: r.n.id,
			kind: r.n.kind as NotificationKind,
			workspaceId: r.n.workspaceId,
			task:
				live && r.project && r.number !== null && r.title !== null
					? {
							id: r.n.taskId,
							ref: taskRef({ number: r.number }, r.project),
							title: r.title,
							statusCategory:
								r.statusCategory === "done" || r.statusCategory === "canceled"
									? r.statusCategory
									: null,
							project: toProjectBriefDTO(r.project),
						}
					: null,
			actor:
				live && r.actorId !== null && r.actorDisabledAt === null
					? { id: r.actorId, name: r.actorName ?? "", avatarUrl: r.actorAvatar }
					: null,
			commentId: live ? r.n.commentId : null,
			createdAt: r.n.createdAt,
			readAt: r.n.readAt,
		};
	});
	const last = page[page.length - 1];
	return {
		items,
		unread: await countUnreadIn(ctx.db, me.id, ws.id, readable),
		nextCursor: rows.length > q.limit && last ? toBase64Url(last.n.id) : null,
	};
}

export async function unreadCount(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<number> {
	const { ws, me } = await loadScope(ctx, actor, workspace, ctx.db);
	return unreadOf(ctx, ctx.db, me.id, ws.id, actor);
}

/** The union fails without a field (`{}`): it is `ids` that is missing (or `all`). */
function parseMarkInput(input: unknown): MarkNotificationsInput {
	try {
		return parseInput(MarkNotificationsInput, input);
	} catch (e) {
		if (e instanceof OcicatError && e.details?.field === "")
			throw new OcicatError(
				"validation",
				{
					es: "Indica «ids» (hasta 100) o «all»: true",
					en: "Give “ids” (up to 100) or “all”: true",
				},
				{ field: "ids" },
			);
		throw e;
	}
}

/** Marks as read; only the caller's own (other ids are ignored). Returns the new unread count. */
export async function markNotifications(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	input: MarkNotificationsInput,
): Promise<{ unread: number }> {
	const data = parseMarkInput(input);
	return runTx(ctx, async (tx) => {
		const { ws, me } = await loadScope(ctx, actor, workspace, tx);
		assertTokenMayWrite(actor);
		// A token marks only the notices of the projects it can read.
		const tokenReadable =
			actor.kind === "user" && actor.token
				? await readableProjectIds(ctx, actor, ws.id, tx)
				: null;
		if (tokenReadable !== null && tokenReadable.length === 0)
			return { unread: 0 };
		await tx
			.update(notifications)
			.set({ readAt: ctx.now() })
			.where(
				and(
					eq(notifications.userId, me.id),
					eq(notifications.workspaceId, ws.id),
					isNull(notifications.readAt),
					"ids" in data ? inArray(notifications.id, data.ids) : undefined,
					tokenReadable === null
						? undefined
						: inArray(
								notifications.taskId,
								tx
									.select({ id: tasks.id })
									.from(tasks)
									.where(inArray(tasks.projectId, tokenReadable)),
							),
				),
			);
		// The live count goes to the person's own screens: all they can read.
		const unread = await unreadOf(ctx, tx, me.id, ws.id);
		announce(tx, { type: "notification", workspaceId: ws.id, unread }, me.id);
		// A token is told only about what it can read.
		return {
			unread:
				actor.kind === "user" && actor.token
					? await unreadOf(ctx, tx, me.id, ws.id, actor)
					: unread,
		};
	});
}

/**
 * Deletes READ notifications created more than `readOlderThanMs` ago and, when
 * `unreadOlderThanMs` is given, unread ones older than that (age by
 * `createdAt`: whoever left the workspace never reads theirs). Returns how
 * many went.
 */
export async function purgeNotifications(
	ctx: Ctx,
	readOlderThanMs: number,
	unreadOlderThanMs: number | null = null,
): Promise<number> {
	for (const age of [readOlderThanMs, unreadOlderThanMs])
		if (age !== null && (!Number.isFinite(age) || age < 0))
			throw new OcicatError("validation", {
				es: "La antigüedad no es válida",
				en: "The age is not valid",
			});
	const now = ctx.now();
	return runTx(ctx, async (tx) => {
		const gone = await tx
			.delete(notifications)
			.where(
				or(
					and(
						isNotNull(notifications.readAt),
						lt(notifications.createdAt, now - readOlderThanMs),
					),
					unreadOlderThanMs === null
						? undefined
						: and(
								isNull(notifications.readAt),
								lt(notifications.createdAt, now - unreadOlderThanMs),
							),
				),
			)
			.returning({ id: notifications.id });
		return gone.length;
	});
}
