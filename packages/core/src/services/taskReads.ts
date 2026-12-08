import {
	type AttachmentDTO,
	formatTaskRef,
	type ListTasksQuery,
	ListTasksQuery as ListTasksQuerySchema,
	normalizeSearch,
	PulsoError,
	parseTaskRef,
	type RelationDTO,
	type StatusCategory,
	type TaskDetailDTO,
	type TaskPageDTO,
	type TaskRefDTO,
	type TaskSummaryDTO,
	type TaskType,
} from "@cactusdeck/pulso-shared";
import {
	and,
	asc,
	count,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	max,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import {
	attachments,
	labels,
	projectKeys,
	projects,
	statuses,
	subscriptions,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
} from "../db/schema";
import type { DbOrTx } from "../db/types";
import { type AccessMemos, accessMemos, assertCan, can } from "../policy";
import { activeClaims, withClaims } from "./claims";
import { fromBase64Url, toBase64Url } from "./cursor";
import { readFieldValues } from "./fieldValues";
import { toAttachmentDTO, toProjectBriefDTO } from "./mappers";
import { canSeeMilestones } from "./milestoneAccess";
import { loadProjectFor, type ProjectRow, projectResource } from "./projects";
import { loadTaskLinks } from "./taskLinks";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

export type TaskRow = typeof tasks.$inferSelect;

export const taskNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos esa tarea",
		en: "We could not find that task",
	});

/**
 * Finds a live task of the workspace by id or by `KEY-N` (any current or
 * previous key of its project, any case). Checks no permission: callers follow
 * with `loadTaskFor`.
 */
export async function resolveTask(
	db: DbOrTx,
	workspaceId: string,
	ref: string,
	opts: { includeDeleted?: boolean } = {},
): Promise<TaskRow> {
	const [byId] = await db
		.select({ task: tasks })
		.from(tasks)
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(and(eq(tasks.id, ref), eq(projects.workspaceId, workspaceId)))
		.limit(1);
	if (byId) {
		if (byId.task.deletedAt !== null && !opts.includeDeleted)
			throw taskNotFound();
		return byId.task;
	}
	const parsed = parseTaskRef(ref.trim());
	if (parsed) {
		const [byRef] = await db
			.select({ task: tasks })
			.from(projectKeys)
			.innerJoin(tasks, eq(tasks.projectId, projectKeys.projectId))
			.where(
				and(
					eq(projectKeys.workspaceId, workspaceId),
					eq(projectKeys.key, parsed.key),
					eq(tasks.number, parsed.number),
				),
			)
			.limit(1);
		if (byRef && (byRef.task.deletedAt === null || opts.includeDeleted))
			return byRef.task;
	}
	throw taskNotFound();
}

/**
 * Finds a live task by id, or by `KEY-N` inside `workspaceId` (else the
 * workspace of the actor's token). Checks no permission: callers follow with
 * `loadTaskFor`. A reference with no workspace to look in is `not_found`.
 */
export async function resolveTaskAnyRef(
	db: DbOrTx,
	actor: Actor,
	ref: string,
	workspaceId?: string,
): Promise<TaskRow> {
	const [byId] = await db
		.select()
		.from(tasks)
		.where(eq(tasks.id, ref))
		.limit(1);
	if (byId) {
		if (byId.deletedAt !== null) throw taskNotFound();
		return byId;
	}
	const ws =
		workspaceId ??
		(actor.kind === "user" ? actor.token?.workspaceId : undefined);
	if (!ws) throw taskNotFound();
	return resolveTask(db, ws, ref);
}

/**
 * What one call that loads many tasks for the same actor (a bulk change, an
 * undo of a session) learns once: the actor's access facts per workspace and
 * each project already allowed for an action. Same actor and `db` only, for
 * the life of that one call: it never sees a change of access made meanwhile,
 * so only calls that change no access may use it.
 */
export interface TaskAccess {
	readonly memos: AccessMemos;
	/** `action:projectId` → the project row, already checked. */
	readonly allowed: Map<string, ProjectRow>;
}

export function createTaskAccess(
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
): TaskAccess {
	return { memos: accessMemos(ctx, actor, db), allowed: new Map() };
}

/**
 * Loads a task and checks `action` on its project. Missing, deleted (unless
 * `includeDeleted`) and invisible tasks are the same `not_found`. `row` is the
 * task as the caller just read it in `db` (not read again); `access` reuses
 * what this call already checked.
 */
export async function loadTaskFor(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	action: Action,
	db: DbOrTx,
	opts: { includeDeleted?: boolean; row?: TaskRow; access?: TaskAccess } = {},
): Promise<{ task: TaskRow; project: ProjectRow }> {
	let task = opts.row?.id === taskId ? opts.row : undefined;
	if (!task)
		[task] = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
	if (!task) throw taskNotFound();
	const key = `${action}:${task.projectId}`;
	let project = opts.access?.allowed.get(key);
	if (!project) {
		try {
			project = await loadProjectFor(ctx, actor, task.projectId, action, db, {
				memos: opts.access?.memos,
			});
		} catch (e) {
			if (e instanceof PulsoError && e.code === "not_found")
				throw taskNotFound();
			throw e;
		}
		opts.access?.allowed.set(key, project);
	}
	if (task.deletedAt !== null && !opts.includeDeleted) throw taskNotFound();
	return { task, project };
}

/** Attachments of a task, oldest first. */
export async function loadTaskAttachments(
	db: DbOrTx,
	taskId: string,
): Promise<AttachmentDTO[]> {
	const rows = await db
		.select()
		.from(attachments)
		.where(eq(attachments.taskId, taskId))
		.orderBy(asc(attachments.createdAt), asc(attachments.id));
	return rows.map(toAttachmentDTO);
}

const chunked = <T>(items: T[], size = 500): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

/** Summaries for a page of tasks of one project: five reads per 500 rows, plus one per 500 parents and epics. */
export async function toTaskSummaries(
	db: DbOrTx,
	rows: TaskRow[],
	project: ProjectRow,
	/** False for whoever does not see milestones (guests): `milestoneId` is then always null. */
	showMilestone: boolean,
): Promise<TaskSummaryDTO[]> {
	const ids = rows.map((r) => r.id);
	const assignees = new Map<string, string[]>();
	const labelIds = new Map<string, string[]>();
	const subtasks = new Map<string, { total: number; done: number }>();
	const editedByAgent = new Set<string>();
	// A sub-task shows its parent's epic (only shown, never stored): the
	// epics of the live parents, one query per 500 parents.
	const parentEpic = new Map<string, string>();
	const parentIds = [
		...new Set(
			rows.flatMap((r) =>
				r.parentId === null || r.type === "epic" ? [] : [r.parentId],
			),
		),
	];
	for (const part of chunked(parentIds)) {
		const parents = await db
			.select({ id: tasks.id, epicId: tasks.epicId })
			.from(tasks)
			.where(
				and(
					inArray(tasks.id, part),
					isNull(tasks.deletedAt),
					isNotNull(tasks.epicId),
				),
			);
		for (const p of parents) if (p.epicId) parentEpic.set(p.id, p.epicId);
	}
	// An epic counts only while it is live: one query per 500 distinct epics.
	const epicIds = [
		...new Set([
			...rows.flatMap((r) => (r.epicId === null ? [] : [r.epicId])),
			...parentEpic.values(),
		]),
	];
	const liveEpics = new Set<string>();
	for (const part of chunked(epicIds)) {
		const live = await db
			.select({ id: tasks.id })
			.from(tasks)
			.where(
				and(
					inArray(tasks.id, part),
					eq(tasks.type, "epic"),
					isNull(tasks.deletedAt),
				),
			);
		for (const e of live) liveEpics.add(e.id);
	}
	for (const part of chunked(ids)) {
		const a = await db
			.select({ taskId: taskAssignees.taskId, userId: taskAssignees.userId })
			.from(taskAssignees)
			.where(inArray(taskAssignees.taskId, part))
			.orderBy(asc(taskAssignees.createdAt), asc(taskAssignees.userId));
		for (const r of a)
			assignees.set(r.taskId, [...(assignees.get(r.taskId) ?? []), r.userId]);
		const l = await db
			.select({ taskId: taskLabels.taskId, labelId: taskLabels.labelId })
			.from(taskLabels)
			.innerJoin(labels, eq(labels.id, taskLabels.labelId))
			.where(inArray(taskLabels.taskId, part))
			.orderBy(asc(labels.name), asc(labels.id));
		for (const r of l)
			labelIds.set(r.taskId, [...(labelIds.get(r.taskId) ?? []), r.labelId]);
		const c = await db
			.select({
				parentId: tasks.parentId,
				category: statuses.category,
				n: count(),
			})
			.from(tasks)
			.innerJoin(statuses, eq(statuses.id, tasks.statusId))
			.where(and(inArray(tasks.parentId, part), isNull(tasks.deletedAt)))
			.groupBy(tasks.parentId, statuses.category);
		for (const r of c) {
			if (r.parentId === null || r.category === "canceled") continue;
			const cur = subtasks.get(r.parentId) ?? { total: 0, done: 0 };
			cur.total += r.n;
			if (r.category === "done") cur.done += r.n;
			subtasks.set(r.parentId, cur);
		}
		// "Edited by an agent": the newest event of the task is the newest MCP one.
		const lastEvent = await db
			.select({ taskId: taskEvents.taskId, at: max(taskEvents.createdAt) })
			.from(taskEvents)
			.where(inArray(taskEvents.taskId, part))
			.groupBy(taskEvents.taskId);
		const lastMcp = await db
			.select({ taskId: taskEvents.taskId, at: max(taskEvents.createdAt) })
			.from(taskEvents)
			.where(and(inArray(taskEvents.taskId, part), eq(taskEvents.via, "mcp")))
			.groupBy(taskEvents.taskId);
		const lastAt = new Map(lastEvent.map((e) => [e.taskId, e.at]));
		for (const e of lastMcp)
			if (e.at !== null && e.at === lastAt.get(e.taskId))
				editedByAgent.add(e.taskId);
	}
	const live = (id: string | null | undefined) =>
		id != null && liveEpics.has(id) ? id : null;
	return rows.map((t) => {
		const epicId = live(t.epicId);
		const parentEpicId =
			epicId === null && t.type !== "epic" && t.parentId !== null
				? live(parentEpic.get(t.parentId))
				: null;
		return {
			id: t.id,
			ref: formatTaskRef(project.key, t.number),
			number: t.number,
			projectId: t.projectId,
			title: t.title,
			statusId: t.statusId,
			priority: t.priority as TaskSummaryDTO["priority"],
			assigneeIds: assignees.get(t.id) ?? [],
			primaryAssigneeId: t.primaryAssigneeId,
			labelIds: labelIds.get(t.id) ?? [],
			estimate: t.estimate,
			startDate: t.startDate,
			dueDate: t.dueDate,
			parentId: t.parentId,
			type: t.type as TaskType,
			epicId,
			parentEpicId,
			cycleId: t.cycleId,
			milestoneId: showMilestone ? t.milestoneId : null,
			subtasks: subtasks.get(t.id) ?? { total: 0, done: 0 },
			rank: t.rank,
			createdAt: t.createdAt,
			updatedAt: t.updatedAt,
			completedAt: t.completedAt,
			...(editedByAgent.has(t.id) ? { editedByAgent: true as const } : {}),
		};
	});
}

async function refsFor(
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
	taskIds: string[],
): Promise<{ visible: Map<string, TaskRefDTO>; hiddenIds: Set<string> }> {
	const visible = new Map<string, TaskRefDTO>();
	const hiddenIds = new Set<string>();
	const unique = [...new Set(taskIds)];
	if (unique.length === 0) return { visible, hiddenIds };
	const rows: {
		task: TaskRow;
		project: ProjectRow;
		category: string;
	}[] = [];
	for (const part of chunked(unique))
		rows.push(
			...(await db
				.select({
					task: tasks,
					project: projects,
					category: statuses.category,
				})
				.from(tasks)
				.innerJoin(projects, eq(projects.id, tasks.projectId))
				.innerJoin(statuses, eq(statuses.id, tasks.statusId))
				.where(and(inArray(tasks.id, part), isNull(tasks.deletedAt)))),
		);
	const readable = new Map<string, boolean>();
	for (const r of rows) {
		let ok = readable.get(r.project.id);
		if (ok === undefined) {
			ok = await can(
				ctx,
				actor,
				"project.read",
				projectResource(r.project),
				db,
			);
			readable.set(r.project.id, ok);
		}
		if (ok)
			visible.set(r.task.id, {
				id: r.task.id,
				ref: formatTaskRef(r.project.key, r.task.number),
				title: r.task.title,
				statusCategory: r.category as StatusCategory,
				project: toProjectBriefDTO(r.project),
			});
		else hiddenIds.add(r.task.id);
	}
	return { visible, hiddenIds };
}

/** Refs of the tasks the actor can read, in the order asked; `hidden` counts live ones they cannot. */
export async function toTaskRefs(
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
	taskIds: string[],
): Promise<{ visible: TaskRefDTO[]; hidden: number }> {
	const { visible, hiddenIds } = await refsFor(ctx, actor, db, taskIds);
	const out: TaskRefDTO[] = [];
	for (const id of new Set(taskIds)) {
		const ref = visible.get(id);
		if (ref) out.push(ref);
	}
	return { visible: out, hidden: hiddenIds.size };
}

/** Full detail of a task the caller already loaded and may read. */
export async function toTaskDetail(
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx,
	task: TaskRow,
	project: ProjectRow,
): Promise<TaskDetailDTO> {
	const [summary] = await toTaskSummaries(
		db,
		[task],
		project,
		await canSeeMilestones(ctx, actor, project.workspaceId, db),
	);
	if (!summary) throw taskNotFound();
	const claim = (await activeClaims(db, [task.id], ctx.now())).get(task.id);
	if (claim) summary.claim = claim;
	const children = await db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(eq(tasks.parentId, task.id), isNull(tasks.deletedAt)))
		.orderBy(asc(tasks.rank), asc(tasks.id));
	const relationRows = await db
		.select()
		.from(taskRelations)
		.where(
			or(
				eq(taskRelations.fromTaskId, task.id),
				eq(taskRelations.toTaskId, task.id),
			),
		)
		.orderBy(asc(taskRelations.createdAt), asc(taskRelations.id));
	const others = relationRows.map((r) =>
		r.fromTaskId === task.id ? r.toTaskId : r.fromTaskId,
	);
	const { visible, hiddenIds } = await refsFor(ctx, actor, db, [
		...(task.parentId ? [task.parentId] : []),
		...(summary.epicId ? [summary.epicId] : []),
		...children.map((c) => c.id),
		...others,
	]);
	const relations: RelationDTO[] = [];
	let hiddenRelationCount = 0;
	for (const r of relationRows) {
		const outgoing = r.fromTaskId === task.id;
		const otherId = outgoing ? r.toTaskId : r.fromTaskId;
		const ref = visible.get(otherId);
		if (ref)
			relations.push({
				id: r.id,
				type: r.type as RelationDTO["type"],
				direction: outgoing ? "outgoing" : "incoming",
				task: ref,
			});
		else if (hiddenIds.has(otherId)) hiddenRelationCount++;
	}
	const parent = task.parentId ? (visible.get(task.parentId) ?? null) : null;
	const epic = summary.epicId ? (visible.get(summary.epicId) ?? null) : null;
	let epicTaskCount: number | undefined;
	if (task.type === "epic") {
		const [linked] = await db
			.select({ n: count() })
			.from(tasks)
			.where(and(eq(tasks.epicId, task.id), isNull(tasks.deletedAt)));
		epicTaskCount = linked?.n ?? 0;
	}
	return {
		...summary,
		parentId: parent?.id ?? null,
		epicId: epic?.id ?? null,
		epic,
		...(epicTaskCount !== undefined ? { epicTaskCount } : {}),
		description: task.description,
		createdBy: task.createdBy,
		project: toProjectBriefDTO(project),
		parent,
		subtaskRefs: children.flatMap((c) => visible.get(c.id) ?? []),
		relations,
		hiddenRelationCount,
		attachments: await loadTaskAttachments(db, task.id),
		fields: await readFieldValues(db, task.id),
		following: await followsTask(db, actor, task, summary.assigneeIds),
		links: await loadTaskLinks(db, task.id),
	};
}

/**
 * Whether the viewer follows a task: their row says so (`following` or
 * `muted`); without a row, being its creator or an assignee is following.
 */
async function followsTask(
	db: DbOrTx,
	actor: Actor,
	task: Pick<TaskRow, "id" | "createdBy">,
	assigneeIds: string[],
): Promise<boolean> {
	if (actor.kind !== "user") return false;
	const [row] = await db
		.select({ state: subscriptions.state })
		.from(subscriptions)
		.where(
			and(
				eq(subscriptions.userId, actor.userId),
				eq(subscriptions.targetType, "task"),
				eq(subscriptions.targetId, task.id),
			),
		)
		.limit(1);
	if (row) return row.state === "following";
	return task.createdBy === actor.userId || assigneeIds.includes(actor.userId);
}

export async function getTask(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	ref: string,
): Promise<TaskDetailDTO> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const found = await resolveTask(ctx.db, ws.id, ref);
	const { task, project } = await loadTaskFor(
		ctx,
		actor,
		found.id,
		"project.read",
		ctx.db,
	);
	return toTaskDetail(ctx, actor, ctx.db, task, project);
}

export async function getTaskById(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
): Promise<TaskDetailDTO> {
	const { task, project } = await loadTaskFor(
		ctx,
		actor,
		taskId,
		"project.read",
		ctx.db,
	);
	return toTaskDetail(ctx, actor, ctx.db, task, project);
}

const encodeCursor = (r: string, i: string): string =>
	toBase64Url(JSON.stringify({ r, i }));

function decodeCursor(cursor: string): { r: string; i: string } {
	try {
		const parsed: unknown = JSON.parse(fromBase64Url(cursor));
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			typeof (parsed as { r?: unknown }).r === "string" &&
			typeof (parsed as { i?: unknown }).i === "string"
		)
			return parsed as { r: string; i: string };
	} catch {
		// falls through to the validation error
	}
	throw new PulsoError(
		"validation",
		{ es: "El cursor no es válido", en: "The cursor is not valid" },
		{
			field: "cursor",
		},
	);
}

const LIKE_ESCAPE = "\\";
const escapeLike = (s: string) =>
	s.replace(/[\\%_]/g, (c) => `${LIKE_ESCAPE}${c}`);

export async function listTasks(
	ctx: Ctx,
	actor: Actor,
	query: Partial<ListTasksQuery> & Pick<ListTasksQuery, "projectId">,
): Promise<TaskPageDTO> {
	const q = parseInput(ListTasksQuerySchema, query);
	const project = await loadProjectFor(ctx, actor, q.projectId, "project.read");
	const filters: SQL[] = [
		eq(tasks.projectId, project.id),
		isNull(tasks.deletedAt),
	];
	if (q.statusId !== undefined) filters.push(eq(tasks.statusId, q.statusId));
	if (q.parentId !== undefined) filters.push(eq(tasks.parentId, q.parentId));
	if (q.q !== undefined) {
		const ref = parseTaskRef(q.q);
		let byRef = false;
		if (ref) {
			const [owned] = await ctx.db
				.select({ key: projectKeys.key })
				.from(projectKeys)
				.where(
					and(
						eq(projectKeys.projectId, project.id),
						eq(projectKeys.key, ref.key),
					),
				)
				.limit(1);
			if (owned) {
				filters.push(eq(tasks.number, ref.number));
				byRef = true;
			}
		}
		if (!byRef)
			filters.push(
				sql`${tasks.searchText} like ${`%${escapeLike(normalizeSearch(q.q))}%`} escape ${LIKE_ESCAPE}`,
			);
	}
	const [{ n: total } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(tasks)
		.where(and(...filters));
	const page = [...filters];
	if (q.cursor !== undefined) {
		const c = decodeCursor(q.cursor);
		const after = or(
			gt(tasks.rank, c.r),
			and(eq(tasks.rank, c.r), gt(tasks.id, c.i)),
		);
		if (after) page.push(after);
	}
	const rows = await ctx.db
		.select()
		.from(tasks)
		.where(and(...page))
		.orderBy(asc(tasks.rank), asc(tasks.id))
		.limit(q.limit + 1);
	const items = rows.slice(0, q.limit);
	const last = items.at(-1);
	return {
		items: await withClaims(
			ctx.db,
			await toTaskSummaries(
				ctx.db,
				items,
				project,
				await canSeeMilestones(ctx, actor, project.workspaceId),
			),
			ctx.now(),
		),
		total,
		nextCursor:
			rows.length > q.limit && last ? encodeCursor(last.rank, last.id) : null,
	};
}
