import {
	ListNotificationsQuery,
	MarkNotificationsInput,
	NOTIFICATION_KINDS,
	type NotificationDTO,
	NotificationKind,
	type NotificationPageDTO,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import {
	and,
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
import { queueNotice } from "./mailOutbox";
import { toProjectBriefDTO } from "./mappers";
import { wantsMail } from "./notifyPrefs";
import {
	type ProjectRow,
	projectResource,
	readableProjectIds,
} from "./projects";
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
	const authorId = actorIdOf(actor);
	for (const n of notices) parseInput(NotificationKind, n.kind);
	const seen = new Set<string>();
	const candidates: NewNotice[] = [];
	for (const n of notices) {
		if (n.userId === authorId || seen.has(n.userId)) continue;
		seen.add(n.userId);
		candidates.push(n);
	}
	const allowed: NewNotice[] = [];
	const memos = new Map<string, AccessMemo>();
	for (const n of candidates) {
		const key = `${project.workspaceId}:${n.userId}`;
		let memo = recipients.get(key);
		if (!memo) {
			memo = createAccessMemo(ctx, asUser(n.userId), project.workspaceId, tx);
			recipients.set(key, memo);
		}
		if (
			await can(
				ctx,
				asUser(n.userId),
				"project.read",
				projectResource(project),
				tx,
				memo,
			)
		) {
			allowed.push(n);
			memos.set(n.userId, memo);
		}
	}
	const now = ctx.now();
	let fresh = allowed;
	const assigned = allowed.filter((n) => n.kind === "assigned");
	if (assigned.length > 0) {
		const recent = await tx
			.select({ userId: notifications.userId })
			.from(notifications)
			.where(
				and(
					eq(notifications.taskId, task.id),
					eq(notifications.kind, "assigned"),
					authorId === null
						? isNull(notifications.actorId)
						: eq(notifications.actorId, authorId),
					isNull(notifications.readAt),
					gt(notifications.createdAt, now - ASSIGNED_DEDUP_WINDOW_MS),
					inArray(
						notifications.userId,
						assigned.map((n) => n.userId),
					),
				),
			);
		const dup = new Set(recent.map((r) => r.userId));
		fresh = allowed.filter((n) => n.kind !== "assigned" || !dup.has(n.userId));
	}
	if (fresh.length === 0) return;
	const rows = fresh.map((n) => ({
		id: newOrderedId(ctx),
		userId: n.userId,
		workspaceId: project.workspaceId,
		taskId: task.id,
		commentId: n.commentId ?? null,
		actorId: authorId,
		kind: n.kind,
		createdAt: now,
		readAt: null,
	}));
	await tx.insert(notifications).values(rows);
	await queueNoticeMail(ctx, tx, rows);
	const unread = await unreadForMany(
		ctx,
		tx,
		project,
		fresh.map((n) => ({ userId: n.userId, memo: memos.get(n.userId) })),
	);
	for (const n of fresh)
		announce(
			tx,
			{
				type: "notification",
				workspaceId: project.workspaceId,
				unread: unread.get(n.userId) ?? 0,
			},
			n.userId,
		);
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
	const people = await tx
		.select({
			id: users.id,
			kind: users.kind,
			email: users.email,
			emailVerifiedAt: users.emailVerifiedAt,
			disabledAt: users.disabledAt,
			notifyPrefs: users.notifyPrefs,
		})
		.from(users)
		.where(
			inArray(
				users.id,
				rows.map((r) => r.userId),
			),
		);
	const byId = new Map(people.map((p) => [p.id, p]));
	for (const row of rows) {
		const p = byId.get(row.userId);
		if (
			p?.kind === "person" &&
			p.email !== null &&
			p.emailVerifiedAt !== null &&
			p.disabledAt === null &&
			wantsMail(p, row.kind)
		)
			await queueNotice(ctx, tx, row.userId, row.id);
	}
}

/**
 * Unread counts for several people in ONE grouped query, with the same rule as
 * `unreadCount` (live tasks of projects the person can read, archived
 * included). Projects other than `project` (already checked by the caller) are
 * checked per person with their memo, and only when they hold unread notices.
 */
async function unreadForMany(
	ctx: Ctx,
	tx: Tx,
	project: ProjectRow,
	people: { userId: string; memo?: AccessMemo }[],
): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	if (people.length === 0) return out;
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
				inArray(
					notifications.userId,
					people.map((p) => p.userId),
				),
				eq(notifications.workspaceId, project.workspaceId),
				isNull(notifications.readAt),
				inArray(notifications.kind, KNOWN_KINDS),
				isNull(tasks.deletedAt),
			),
		)
		.groupBy(notifications.userId, tasks.projectId);
	const memoOf = new Map(people.map((p) => [p.userId, p.memo]));
	for (const r of rows) {
		let ok = r.projectId === project.id;
		if (!ok)
			ok = await can(
				ctx,
				asUser(r.userId),
				"project.read",
				{
					type: "project",
					workspaceId: project.workspaceId,
					projectId: r.projectId,
				},
				tx,
				memoOf.get(r.userId),
			);
		if (ok) out.set(r.userId, (out.get(r.userId) ?? 0) + Number(r.n));
	}
	return out;
}

/** The rows of a task in `subscriptions`: who follows it by hand (or automatically) and who muted it. */
async function taskSubscriptions(
	tx: Tx,
	taskId: string,
): Promise<Map<string, "following" | "muted">> {
	const rows = await tx
		.select({ userId: subscriptions.userId, state: subscriptions.state })
		.from(subscriptions)
		.where(
			and(
				eq(subscriptions.targetType, "task"),
				eq(subscriptions.targetId, taskId),
			),
		);
	return new Map(rows.map((r) => [r.userId, r.state]));
}

/** Followers of a task given its `subscriptions` rows: assignees + creator + following − muted. */
async function followersOf(
	tx: Tx,
	task: Pick<TaskRow, "id" | "createdBy">,
	subs: Map<string, "following" | "muted">,
): Promise<Set<string>> {
	const rows = await tx
		.select({ userId: taskAssignees.userId })
		.from(taskAssignees)
		.where(eq(taskAssignees.taskId, task.id));
	const ids = new Set(rows.map((r) => r.userId));
	if (task.createdBy) ids.add(task.createdBy);
	for (const [userId, state] of subs)
		if (state === "following") ids.add(userId);
		else ids.delete(userId);
	return ids;
}

/**
 * Who follows a task (`comment` and `status`): its assignees, its creator and
 * who follows it, minus who muted it.
 */
export async function taskFollowerIds(
	tx: Tx,
	task: Pick<TaskRow, "id" | "createdBy">,
): Promise<string[]> {
	return [
		...(await followersOf(tx, task, await taskSubscriptions(tx, task.id))),
	];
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

/** `assigned` for the people just added to a task. */
export async function notifyAssigned(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id">,
	project: ProjectRow,
	addedUserIds: string[],
	recipients?: RecipientMemos,
): Promise<void> {
	await createNotifications(
		ctx,
		tx,
		actor,
		task,
		project,
		addedUserIds.map((userId) => ({ userId, kind: "assigned" as const })),
		recipients,
	);
}

/**
 * `status` for the followers of a task that just entered a `done` or
 * `canceled` category (call after the change is written), and for the
 * followers of its project who did not mute the task. `except` are people
 * already told something else by the same change.
 */
export async function notifyStatusChange(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id" | "createdBy">,
	project: ProjectRow,
	category: string,
	except: string[] = [],
	recipients?: RecipientMemos,
): Promise<void> {
	if (category !== "done" && category !== "canceled") return;
	const subs = await taskSubscriptions(tx, task.id);
	const ids = await followersOf(tx, task, subs);
	for (const userId of await projectFollowerIds(tx, project.id))
		if (subs.get(userId) !== "muted") ids.add(userId);
	const skip = new Set(except);
	const followers = [...ids].filter((id) => !skip.has(id));
	await createNotifications(
		ctx,
		tx,
		actor,
		task,
		project,
		followers.map((userId) => ({ userId, kind: "status" as const })),
		recipients,
	);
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
	new PulsoError("validation", "El cursor no es válido", { field: "cursor" });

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
	// Nothing unread can be shown or counted without a readable project.
	if (q.unread && readable.length === 0)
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
		if (e instanceof PulsoError && e.details?.field === "")
			throw new PulsoError(
				"validation",
				"Indica «ids» (hasta 100) o «all»: true",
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
			throw new PulsoError("validation", "La antigüedad no es válida");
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
