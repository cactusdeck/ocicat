import {
	type CreateTaskInput,
	CreateTaskInput as CreateTaskInputSchema,
	type FieldValuesInput,
	generateKeyBetween,
	MAX_ASSIGNEES,
	MAX_LABELS,
	MCP_BULK_MAX,
	MCP_CREATE_MAX,
	type MoveTaskInput,
	MoveTaskInput as MoveTaskInputSchema,
	normalizeSearch,
	OcicatError,
	type StatusCategory,
	type StatusEventSource,
	type TaskDetailDTO,
	type TaskSummaryDTO,
	type TaskType,
	type TaskWarning,
	type Text,
	type UpdateTaskInput,
	UpdateTaskInput as UpdateTaskInputSchema,
	withDetails,
} from "@ocicat/shared";
import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNull,
	lt,
	ne,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import {
	labels,
	projects,
	statuses,
	taskAssignees,
	taskEvents,
	taskLabels,
	tasks,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { assertCan } from "../policy";
import {
	type AssignableMemo,
	assertAssignable,
	assertLabelsInWorkspace,
} from "./assignable";
import { releaseClaims, releaseClaimsIfClosing, withClaims } from "./claims";
import { assertValidCycle } from "./cycleRules";
import {
	actorVia,
	type EventInput,
	eventOrigin,
	labelRemovedEvent,
	recordEvents,
	recordTaskEvents,
	statusEvent,
} from "./events";
import { applyFieldValues } from "./fieldValues";
import { canSeeMilestones } from "./milestoneAccess";
import { assertValidMilestone } from "./milestoneRules";
import {
	notifyCreated,
	notifyStatusChange,
	notifyTaskUpdates,
	type RecipientMemos,
	type TaskUpdateNotices,
} from "./notifications";
import { loadProjectFor, type ProjectRow } from "./projects";
import {
	announce,
	announceTaskIds,
	BULK_TASK_EVENT_LIMIT,
	projectEvent,
	taskEvent,
} from "./realtime";
import { completedAtFor } from "./statuses";
import { autoFollow } from "./subscriptions";
import { rankAfter, rankAtEnd } from "./taskRank";
import {
	createTaskAccess,
	loadTaskFor,
	resolveTask,
	resolveTaskAnyRef,
	type TaskAccess,
	type TaskRow,
	toTaskDetail,
	toTaskSummaries,
} from "./taskReads";
import { templateSubtaskTitles } from "./templates";
import { parseInput } from "./validate";
import { queueAgentWakeups } from "./wakeups";
import { emitWebhookEvents } from "./webhookEvents";
import { wipWarnings, withWarnings } from "./wip";
import { resolveWorkspace } from "./workspaces";

export type StatusRow = typeof statuses.$inferSelect;

async function projectStatuses(
	db: DbOrTx,
	projectId: string,
): Promise<StatusRow[]> {
	return db
		.select()
		.from(statuses)
		.where(eq(statuses.projectId, projectId))
		.orderBy(asc(statuses.position));
}

function invalidStatus(list: StatusRow[]): OcicatError {
	return new OcicatError(
		"validation",
		{
			es: "Ese estado no pertenece a este proyecto",
			en: "That status does not belong to this project",
		},
		{
			field: "statusId",
			valid: list.map((s) => ({ id: s.id, name: s.name })),
		},
	);
}

/** Writes one task (with its history, assignees, labels, wake-ups and live event) inside `tx`. */
async function insertTask(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	data: CreateTaskInput,
	assigneeField?: string,
): Promise<{ row: TaskRow; project: ProjectRow }> {
	const project = await loadProjectFor(
		ctx,
		actor,
		data.projectId,
		"project.write",
		tx,
	);
	const subtaskTitles =
		data.templateId === undefined
			? []
			: await templateSubtaskTitles(tx, project.id, data.templateId);
	const list = await projectStatuses(tx, project.id);
	const status =
		data.statusId === undefined
			? list.find((s) => s.category === "unstarted")
			: list.find((s) => s.id === data.statusId);
	if (!status) throw invalidStatus(list);
	const assigneeIds = [...new Set(data.assigneeIds)];
	const labelIds = [...new Set(data.labelIds)];
	await assertAssignable(ctx, tx, project, assigneeIds, assigneeField);
	await assertLabelsInWorkspace(tx, project.workspaceId, labelIds);
	if (data.parentId) {
		const [parent] = await tx
			.select({ projectId: tasks.projectId, deletedAt: tasks.deletedAt })
			.from(tasks)
			.where(eq(tasks.id, data.parentId))
			.limit(1);
		if (!parent || parent.projectId !== project.id || parent.deletedAt)
			throw new OcicatError(
				"validation",
				{
					es: "La tarea padre debe existir en este mismo proyecto",
					en: "The parent task must exist in this same project",
				},
				{ field: "parentId" },
			);
	}
	const id = ctx.newId();
	await assertValidEpic(
		tx,
		{ id, projectId: project.id, type: data.type },
		data.epicId ?? null,
	);
	await assertValidCycle(tx, project.id, data.cycleId ?? null);
	await assertValidMilestone(tx, project.workspaceId, data.milestoneId ?? null);
	// Numbering is read-then-write on purpose: `runTx` serializes every writer
	// of a database and Ocicat runs one process per database, so nobody can
	// take `next_number` between the read in `loadProjectFor` and the update
	// below. A database shared by several processes must switch to an atomic
	// increment (`update ... returning`) before it is supported.
	const now = ctx.now();
	const row = {
		id,
		projectId: project.id,
		number: project.nextNumber,
		title: data.title,
		searchText: normalizeSearch(data.title),
		description: data.description,
		statusId: status.id,
		priority: data.priority,
		estimate: data.estimate ?? null,
		startDate: data.startDate ?? null,
		dueDate: data.dueDate ?? null,
		parentId: data.parentId ?? null,
		type: data.type,
		epicId: data.epicId ?? null,
		cycleId: data.cycleId ?? null,
		milestoneId: data.milestoneId ?? null,
		primaryAssigneeId: data.primaryAssigneeId ?? null,
		rank: await rankAtEnd(tx, project.id),
		createdBy: actor.kind === "user" ? actor.userId : null,
		createdAt: now,
		updatedAt: now,
		completedAt: completedAtFor(status.category as StatusCategory, null, now),
		deletedAt: null,
	} satisfies typeof tasks.$inferInsert;
	try {
		await tx.insert(tasks).values(row);
	} catch (e) {
		if (isUniqueViolation(e))
			throw new OcicatError("conflict", {
				es: "Prueba de nuevo: otra persona creó una tarea a la vez",
				en: "Try again: someone else created a task at the same time",
			});
		throw e;
	}
	await tx
		.update(projects)
		.set({ nextNumber: project.nextNumber + 1 })
		.where(eq(projects.id, project.id));
	if (assigneeIds.length > 0)
		await tx.insert(taskAssignees).values(
			assigneeIds.map((userId) => ({
				taskId: row.id,
				userId,
				createdAt: now,
			})),
		);
	if (labelIds.length > 0)
		await tx
			.insert(taskLabels)
			.values(labelIds.map((labelId) => ({ taskId: row.id, labelId })));
	const fieldEvents = data.fields
		? await applyFieldValues(ctx, tx, actor, row, project, data.fields)
		: [];
	await recordEvents(ctx, tx, actor, row.id, [
		{ kind: "created", data: {} },
		...fieldEvents,
	]);
	await autoFollow(ctx, tx, [row.createdBy, ...assigneeIds], row.id);
	await notifyCreated(ctx, tx, actor, row, project, assigneeIds);
	await queueAgentWakeups(ctx, tx, actor, row, project, assigneeIds);
	announce(tx, taskEvent("created", row, project, actor, ctx));
	await announceTaskIds(tx, ctx, actor, [row.parentId], "updated");
	// The template adds only its subtasks; every other value arrived explicitly.
	for (const title of subtaskTitles)
		await insertTask(
			ctx,
			actor,
			tx,
			parseInput(CreateTaskInputSchema, {
				projectId: project.id,
				title,
				parentId: row.id,
			}),
		);
	return { row: row as TaskRow, project };
}

export async function createTask(
	ctx: Ctx,
	actor: Actor,
	input: Partial<CreateTaskInput> &
		Pick<CreateTaskInput, "projectId" | "title">,
): Promise<TaskDetailDTO> {
	const data = parseInput(CreateTaskInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { row, project } = await insertTask(ctx, actor, tx, data);
		const warnings = await wipWarnings(
			tx,
			project.id,
			await createdStatusIds(tx, [row]),
		);
		return withWarnings(
			await toTaskDetail(ctx, actor, tx, row, project),
			warnings,
		);
	});
}

/** The columns a fresh task fills: its own and those of the sub-tasks its template added. */
async function createdStatusIds(tx: Tx, rows: TaskRow[]): Promise<string[]> {
	const subs =
		rows.length === 0
			? []
			: await tx
					.select({ statusId: tasks.statusId })
					.from(tasks)
					.where(
						and(
							inArray(
								tasks.parentId,
								rows.map((r) => r.id),
							),
							isNull(tasks.deletedAt),
						),
					);
	return [...rows.map((r) => r.statusId), ...subs.map((s) => s.statusId)];
}

/** How a caller wants rejections to name its arguments (the MCP tools say `assignees`, not `assigneeIds`). */
export interface TaskToolFields {
	fields?: { assignees?: string };
}

/** Adds the position of the failing item to a rejection, keeping its code and details. */
function withDetail(e: unknown, extra: Record<string, unknown>): unknown {
	return e instanceof OcicatError ? withDetails(e, extra) : e;
}

const wrongCount = (max: number) =>
	new OcicatError(
		"validation",
		{
			es: `Indica entre 1 y ${max} tareas`,
			en: `Give between 1 and ${max} tasks`,
		},
		{
			field: "issues",
			max,
		},
	);

/**
 * Creates 1 to 20 tasks in one transaction (all or nothing, one batch of live
 * events). REST and MCP both use it; a failing item names its position in
 * `details.index`.
 */
export async function createTasks(
	ctx: Ctx,
	actor: Actor,
	inputs: (Partial<CreateTaskInput> &
		Pick<CreateTaskInput, "projectId" | "title">)[],
	opts: TaskToolFields = {},
): Promise<TaskDetailDTO[]> {
	if (inputs.length < 1 || inputs.length > MCP_CREATE_MAX)
		throw wrongCount(MCP_CREATE_MAX);
	const parsed = inputs.map((input, index) => {
		try {
			return parseInput(CreateTaskInputSchema, input);
		} catch (e) {
			throw withDetail(e, { index });
		}
	});
	return runTx(ctx, async (tx) => {
		const out: TaskDetailDTO[] = [];
		const created: TaskRow[] = [];
		for (const [index, data] of parsed.entries()) {
			try {
				const { row, project } = await insertTask(
					ctx,
					actor,
					tx,
					data,
					opts.fields?.assignees,
				);
				created.push(row);
				out.push(await toTaskDetail(ctx, actor, tx, row, project));
			} catch (e) {
				throw withDetail(e, { index });
			}
		}
		// Counted once at the end, so every task of a filled column reports the same count.
		const warnings = new Map<string, TaskWarning[]>();
		for (const projectId of new Set(created.map((r) => r.projectId))) {
			const mine = created.filter((r) => r.projectId === projectId);
			for (const w of await wipWarnings(
				tx,
				projectId,
				await createdStatusIds(tx, mine),
			))
				warnings.set(w.statusId, [w]);
		}
		return out.map((dto) => {
			const own = warnings.get(dto.statusId);
			return own ? withWarnings(dto, own) : dto;
		});
	});
}

/** Edits of the same description by the same person merge for this long after the first one. */
const DESCRIPTION_MERGE_WINDOW_MS = 10 * 60_000;

const CYCLE_MESSAGE = {
	es: "Una tarea no puede ser sub-tarea de sí misma ni de sus sub-tareas",
	en: "A task cannot be a sub-task of itself or of its sub-tasks",
};

export async function assertValidParent(
	db: DbOrTx,
	task: TaskRow,
	parentId: string,
) {
	const invalid = (message: Text) =>
		new OcicatError("validation", message, { field: "parentId" });
	if (parentId === task.id) throw invalid(CYCLE_MESSAGE);
	const [parent] = await db
		.select({
			projectId: tasks.projectId,
			parentId: tasks.parentId,
			deletedAt: tasks.deletedAt,
		})
		.from(tasks)
		.where(eq(tasks.id, parentId))
		.limit(1);
	if (!parent || parent.projectId !== task.projectId || parent.deletedAt)
		throw invalid({
			es: "La tarea padre debe existir en este mismo proyecto",
			en: "The parent task must exist in this same project",
		});
	// Walk up from the candidate: reaching this task means it descends from it.
	const seen = new Set<string>([parentId]);
	let cur = parent.parentId;
	while (cur !== null && !seen.has(cur)) {
		if (cur === task.id) throw invalid(CYCLE_MESSAGE);
		seen.add(cur);
		const [up] = await db
			.select({ parentId: tasks.parentId })
			.from(tasks)
			.where(eq(tasks.id, cur))
			.limit(1);
		cur = up?.parentId ?? null;
	}
}

const EPIC_MISSING_MESSAGE = {
	es: "La épica debe ser una tarea de tipo épica de este mismo proyecto",
	en: "The epic must be a task of type epic in this same project",
};

/**
 * Checks that `epicId` can be the epic of `task` (null always can). The epic
 * must be a live task of type `epic` in the task's project; an epic cannot have
 * an epic and no task can be its own. Rejections name `epicId`.
 */
export async function assertValidEpic(
	db: DbOrTx,
	task: { id: string; projectId: string; type: TaskType },
	epicId: string | null,
): Promise<void> {
	if (epicId === null) return;
	const invalid = (message: Text) =>
		new OcicatError("validation", message, { field: "epicId" });
	if (task.type === "epic")
		throw invalid({
			es: "Una épica no puede tener épica",
			en: "An epic cannot have an epic",
		});
	if (epicId === task.id)
		throw invalid({
			es: "Una tarea no puede ser su propia épica",
			en: "A task cannot be its own epic",
		});
	const [epic] = await db
		.select({
			projectId: tasks.projectId,
			type: tasks.type,
			deletedAt: tasks.deletedAt,
		})
		.from(tasks)
		.where(eq(tasks.id, epicId))
		.limit(1);
	if (
		!epic ||
		epic.projectId !== task.projectId ||
		epic.type !== "epic" ||
		epic.deletedAt
	)
		throw invalid(EPIC_MISSING_MESSAGE);
}

/** Whether `epicId` names a live epic: a task of type `epic` that is not in the trash. */
export async function isLiveEpic(db: DbOrTx, epicId: string): Promise<boolean> {
	const [epic] = await db
		.select({ id: tasks.id })
		.from(tasks)
		.where(
			and(
				eq(tasks.id, epicId),
				eq(tasks.type, "epic"),
				isNull(tasks.deletedAt),
			),
		)
		.limit(1);
	return epic !== undefined;
}

/** Whether a stored event came from the same token, client and agent session as `actor`. */
function sameOrigin(
	prev: Pick<
		typeof taskEvents.$inferSelect,
		"tokenId" | "clientName" | "agentSessionId"
	>,
	actor: Actor,
): boolean {
	const o = eventOrigin(actor);
	return (
		prev.tokenId === o.tokenId &&
		prev.clientName === o.clientName &&
		prev.agentSessionId === o.agentSessionId
	);
}

/** Merges a description edit into the actor's latest description event while its window is open. */
async function recordDescriptionEdit(
	tx: DbOrTx,
	actor: Actor,
	taskId: string,
	from: string,
	to: string,
	now: number,
): Promise<EventInput | null> {
	const actorId = actor.kind === "user" ? actor.userId : null;
	const [prev] = await tx
		.select()
		.from(taskEvents)
		.where(
			and(eq(taskEvents.taskId, taskId), eq(taskEvents.kind, "description")),
		)
		.orderBy(desc(taskEvents.createdAt), desc(taskEvents.id))
		.limit(1);
	// Never merge into an undo's own event or into one that was undone: that
	// would rewrite (or delete) history an undo depends on.
	if (
		prev &&
		prev.undoneBy === null &&
		!prev.data.includes('"undoOf"') &&
		prev.actorId === actorId &&
		prev.via === actorVia(actor) &&
		sameOrigin(prev, actor) &&
		now - prev.createdAt < DESCRIPTION_MERGE_WINDOW_MS
	) {
		let original: unknown;
		try {
			original = (JSON.parse(prev.data) as { from?: unknown }).from;
		} catch {
			original = undefined;
		}
		if (typeof original === "string") {
			if (original === to)
				await tx.delete(taskEvents).where(eq(taskEvents.id, prev.id));
			else
				await tx
					.update(taskEvents)
					.set({ data: JSON.stringify({ from: original, to }) })
					.where(eq(taskEvents.id, prev.id));
			return null;
		}
	}
	return { kind: "description", data: { from, to } };
}

interface AppliedUpdate {
	task: TaskRow;
	project: ProjectRow;
	/** The row after the change (the same row when nothing changed). */
	updated: TaskRow;
	/** History to record for the task (the caller writes it, in one batch for many). */
	events: EventInput[];
	changed: boolean;
	/** Parent tasks whose sub-task counts moved. */
	parentIds: (string | null)[];
	/** Who to tell: the caller tells everyone of the call at once (`notifyTaskUpdates`). */
	notices: TaskUpdateNotices;
	/**
	 * The description changed but its history line was merged into the
	 * previous one (no event to record): the caller still tells the webhooks.
	 */
	descriptionMerged?: boolean;
}

/**
 * What one update call (one task or a bulk of them: one actor, one
 * transaction) reads once and reuses for every task: what the actor may do,
 * who may be assigned, and the access of the people it tells. An update never
 * changes anyone's access, so none of it goes stale during the call.
 */
interface UpdateScope {
	access: TaskAccess;
	assignable: AssignableMemo;
	recipients: RecipientMemos;
	/** Statuses by project (an update changes none). */
	statuses: Map<string, StatusRow[]>;
	/** Assignees who are agents to wake (`queueAgentWakeups`), by user id. */
	agents: Map<string, boolean>;
}

const updateScope = (ctx: Ctx, actor: Actor, tx: Tx): UpdateScope => ({
	access: createTaskAccess(ctx, actor, tx),
	assignable: new Map(),
	recipients: new Map(),
	statuses: new Map(),
	agents: new Map(),
});

/**
 * Applies `data` to one task inside `tx`: row, assignees, labels, notices,
 * wake-ups and claim release. History and live events are left to the caller
 * so a bulk change can write them in one batch. `row` is the task as the
 * caller just read it in `tx`.
 */
async function applyUpdate(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	taskId: string,
	data: UpdateTaskInput,
	scope: UpdateScope,
	opts: { assigneeField?: string; row?: TaskRow } = {},
): Promise<AppliedUpdate> {
	const { task, project } = await loadTaskFor(
		ctx,
		actor,
		taskId,
		"project.write",
		tx,
		{ row: opts.row, access: scope.access },
	);
	const now = ctx.now();
	const changes: Partial<typeof tasks.$inferInsert> = {};
	const events: EventInput[] = [];
	let descriptionEdit: { from: string; to: string } | null = null;
	let descriptionMerged = false;
	let enteredCategory: string | null = null;

	if (data.title !== undefined && data.title !== task.title) {
		changes.title = data.title;
		changes.searchText = normalizeSearch(data.title);
		events.push({
			kind: "title",
			data: { from: task.title, to: data.title },
		});
	}
	if (data.description !== undefined && data.description !== task.description) {
		changes.description = data.description;
		descriptionEdit = { from: task.description, to: data.description };
	}
	if (data.statusId !== undefined && data.statusId !== task.statusId) {
		let list = scope.statuses.get(project.id);
		if (!list) {
			list = await projectStatuses(tx, project.id);
			scope.statuses.set(project.id, list);
		}
		const next = list.find((s) => s.id === data.statusId);
		if (!next) throw invalidStatus(list);
		changes.statusId = next.id;
		enteredCategory = next.category;
		changes.completedAt = completedAtFor(
			next.category as StatusCategory,
			task.completedAt,
			now,
		);
		const prev = list.find((s) => s.id === task.statusId);
		events.push(
			statusEvent(
				{ id: task.statusId, name: prev?.name ?? "" },
				next,
				task.completedAt,
			),
		);
	}
	if (data.priority !== undefined && data.priority !== task.priority) {
		changes.priority = data.priority;
		events.push({
			kind: "priority",
			data: { from: task.priority, to: data.priority },
		});
	}
	if (data.estimate !== undefined && data.estimate !== task.estimate) {
		changes.estimate = data.estimate;
		events.push({
			kind: "estimate",
			data: { from: task.estimate, to: data.estimate },
		});
	}
	if (data.startDate !== undefined || data.dueDate !== undefined) {
		const start =
			data.startDate !== undefined ? data.startDate : task.startDate;
		const due = data.dueDate !== undefined ? data.dueDate : task.dueDate;
		if (start && due && start > due)
			throw new OcicatError(
				"validation",
				{
					es: "La fecha límite no puede ser anterior a la de inicio",
					en: "The due date cannot be before the start date",
				},
				{ field: data.dueDate !== undefined ? "dueDate" : "startDate" },
			);
	}
	if (data.startDate !== undefined && data.startDate !== task.startDate) {
		changes.startDate = data.startDate;
		events.push({
			kind: "start_date",
			data: { from: task.startDate, to: data.startDate },
		});
	}
	if (data.dueDate !== undefined && data.dueDate !== task.dueDate) {
		changes.dueDate = data.dueDate;
		events.push({
			kind: "due_date",
			data: { from: task.dueDate, to: data.dueDate },
		});
	}
	if (data.parentId !== undefined && data.parentId !== task.parentId) {
		if (data.parentId !== null)
			await assertValidParent(tx, task, data.parentId);
		changes.parentId = data.parentId;
		events.push({
			kind: "parent",
			data: { from: task.parentId, to: data.parentId },
		});
	}

	if (data.type !== undefined && data.type !== task.type) {
		if (task.type === "epic") {
			const [linked] = await tx
				.select({ n: count() })
				.from(tasks)
				.where(and(eq(tasks.epicId, task.id), isNull(tasks.deletedAt)));
			const n = linked?.n ?? 0;
			if (n > 0)
				throw new OcicatError(
					"conflict",
					{
						es: `Esta épica tiene ${n} ${n === 1 ? "tarea" : "tareas"}; quítalas primero`,
						en: `This epic has ${n} ${n === 1 ? "task" : "tasks"}; remove ${n === 1 ? "it" : "them"} first`,
					},
					{ field: "type", taskCount: n },
				);
		}
		changes.type = data.type;
		events.push({
			kind: "type",
			data: { from: task.type, to: data.type },
		});
	}
	{
		// A link to an epic in the trash shows as "no epic"; becoming an epic drops
		// it without an event (nothing visible changes), so restoring the old epic
		// can never hang an epic under an epic.
		if (
			changes.type === "epic" &&
			data.epicId === undefined &&
			task.epicId !== null &&
			!(await isLiveEpic(tx, task.epicId))
		)
			changes.epicId = null;
		const epicId =
			data.epicId !== undefined
				? data.epicId
				: changes.epicId === null
					? null
					: task.epicId;
		const epicChanged = data.epicId !== undefined && epicId !== task.epicId;
		if (epicChanged || (changes.type === "epic" && epicId !== null))
			await assertValidEpic(
				tx,
				{
					id: task.id,
					projectId: task.projectId,
					type: (changes.type ?? task.type) as TaskType,
				},
				epicId,
			);
		if (epicChanged) {
			changes.epicId = epicId;
			events.push({
				kind: "epic",
				data: { from: task.epicId, to: epicId },
			});
		}
	}

	if (data.cycleId !== undefined && data.cycleId !== task.cycleId) {
		await assertValidCycle(tx, task.projectId, data.cycleId);
		changes.cycleId = data.cycleId;
		events.push({
			kind: "cycle",
			data: { from: task.cycleId, to: data.cycleId },
		});
	}

	if (data.milestoneId !== undefined && data.milestoneId !== task.milestoneId) {
		await assertValidMilestone(tx, project.workspaceId, data.milestoneId);
		changes.milestoneId = data.milestoneId;
		events.push({
			kind: "milestone",
			data: { from: task.milestoneId, to: data.milestoneId },
		});
	}

	// Assignees: final = current + added - removed; events from the real diff.
	const currentRows = await tx
		.select({ userId: taskAssignees.userId })
		.from(taskAssignees)
		.where(eq(taskAssignees.taskId, task.id))
		.orderBy(asc(taskAssignees.createdAt), asc(taskAssignees.userId));
	const current = currentRows.map((r) => r.userId);
	const finalSet = new Set(current);
	for (const id of data.addAssigneeIds ?? []) finalSet.add(id);
	for (const id of data.removeAssigneeIds ?? []) finalSet.delete(id);
	const addedUsers = [...finalSet].filter((id) => !current.includes(id));
	const removedUsers = current.filter((id) => !finalSet.has(id));
	if (addedUsers.length > 0 && finalSet.size > MAX_ASSIGNEES)
		throw new OcicatError(
			"validation",
			{
				es: `Una tarea admite como máximo ${MAX_ASSIGNEES} asignados`,
				en: `A task can have at most ${MAX_ASSIGNEES} assignees`,
			},
			{ field: "assigneeIds", limit: MAX_ASSIGNEES },
		);
	await assertAssignable(
		ctx,
		tx,
		project,
		addedUsers,
		opts.assigneeField,
		scope.assignable,
	);
	for (const userId of addedUsers)
		events.push({ kind: "assignee_added", data: { userId } });
	for (const userId of removedUsers)
		events.push({ kind: "assignee_removed", data: { userId } });

	const wantedPrimary =
		data.primaryAssigneeId !== undefined
			? data.primaryAssigneeId
			: task.primaryAssigneeId;
	let primary = wantedPrimary;
	if (primary !== null && !finalSet.has(primary)) {
		if (data.primaryAssigneeId === undefined) primary = null;
		else
			throw new OcicatError(
				"validation",
				{
					es: "El responsable principal debe estar entre los asignados",
					en: "The main assignee must be one of the assignees",
				},
				{ field: "primaryAssigneeId" },
			);
	}
	if (primary !== task.primaryAssigneeId) {
		changes.primaryAssigneeId = primary;
		events.push({
			kind: "primary_assignee",
			data: { from: task.primaryAssigneeId, to: primary },
		});
	}

	// Labels.
	const labelRows = await tx
		.select({ labelId: taskLabels.labelId })
		.from(taskLabels)
		.where(eq(taskLabels.taskId, task.id));
	const currentLabels = labelRows.map((r) => r.labelId);
	const finalLabels = new Set(currentLabels);
	for (const id of data.addLabelIds ?? []) finalLabels.add(id);
	for (const id of data.removeLabelIds ?? []) finalLabels.delete(id);
	const addedLabels = [...finalLabels].filter(
		(id) => !currentLabels.includes(id),
	);
	const removedLabels = currentLabels.filter((id) => !finalLabels.has(id));
	if (addedLabels.length > 0 && finalLabels.size > MAX_LABELS)
		throw new OcicatError(
			"validation",
			{
				es: `Una tarea admite como máximo ${MAX_LABELS} etiquetas`,
				en: `A task can have at most ${MAX_LABELS} labels`,
			},
			{ field: "addLabelIds", limit: MAX_LABELS },
		);
	await assertLabelsInWorkspace(
		tx,
		project.workspaceId,
		addedLabels,
		"addLabelIds",
	);
	for (const labelId of addedLabels)
		events.push({ kind: "label_added", data: { labelId } });
	if (removedLabels.length > 0) {
		const names = await tx
			.select({ id: labels.id, name: labels.name })
			.from(labels)
			.where(inArray(labels.id, removedLabels));
		const nameOf = new Map(names.map((n) => [n.id, n.name]));
		for (const labelId of removedLabels)
			events.push(
				labelRemovedEvent({ id: labelId, name: nameOf.get(labelId) ?? "" }),
			);
	}

	if (data.fields)
		events.push(
			...(await applyFieldValues(ctx, tx, actor, task, project, data.fields)),
		);

	const columnsChanged = Object.keys(changes).length > 0;
	if (!columnsChanged && events.length === 0)
		return {
			task,
			project,
			updated: task,
			events,
			changed: false,
			parentIds: [],
			notices: { task, project, added: [], category: null },
		};

	const updated = { ...task, ...changes, updatedAt: now } as TaskRow;
	await tx
		.update(tasks)
		.set({ ...changes, updatedAt: now })
		.where(eq(tasks.id, task.id));
	if (removedUsers.length > 0)
		await tx
			.delete(taskAssignees)
			.where(
				and(
					eq(taskAssignees.taskId, task.id),
					inArray(taskAssignees.userId, removedUsers),
				),
			);
	if (addedUsers.length > 0)
		await tx.insert(taskAssignees).values(
			addedUsers.map((userId) => ({
				taskId: task.id,
				userId,
				createdAt: now,
			})),
		);
	await autoFollow(ctx, tx, addedUsers, task.id);
	await queueAgentWakeups(
		ctx,
		tx,
		actor,
		task,
		project,
		addedUsers,
		scope.agents,
	);
	if (enteredCategory !== null)
		await releaseClaimsIfClosing(tx, [task.id], enteredCategory);
	if (removedLabels.length > 0)
		await tx
			.delete(taskLabels)
			.where(
				and(
					eq(taskLabels.taskId, task.id),
					inArray(taskLabels.labelId, removedLabels),
				),
			);
	if (addedLabels.length > 0)
		await tx
			.insert(taskLabels)
			.values(addedLabels.map((labelId) => ({ taskId: task.id, labelId })));
	if (descriptionEdit) {
		const e = await recordDescriptionEdit(
			tx,
			actor,
			task.id,
			descriptionEdit.from,
			descriptionEdit.to,
			now,
		);
		if (e) events.push(e);
		else descriptionMerged = true;
	}
	return {
		task,
		project,
		updated,
		events,
		changed: true,
		parentIds:
			changes.parentId !== undefined ? [task.parentId, changes.parentId] : [],
		descriptionMerged,
		notices: {
			task: updated,
			project,
			added: addedUsers,
			category: enteredCategory,
		},
	};
}

/** Webhooks for description edits whose history line was merged (they wrote no event). */
async function emitMergedDescriptions(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	applied: AppliedUpdate[],
): Promise<void> {
	for (const a of applied)
		if (a.descriptionMerged)
			await emitWebhookEvents(
				ctx,
				tx,
				a.project.workspaceId,
				[
					{
						event: "task.updated",
						projectId: a.project.id,
						taskId: a.task.id,
						changes: ["description"],
					},
				],
				actor,
			);
}

export async function updateTask(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	input: UpdateTaskInput,
): Promise<TaskDetailDTO> {
	const data = parseInput(UpdateTaskInputSchema, input);
	return runTx(ctx, async (tx) => {
		const scope = updateScope(ctx, actor, tx);
		const done = await applyUpdate(ctx, actor, tx, taskId, data, scope);
		await notifyTaskUpdates(ctx, tx, actor, [done.notices], scope.recipients);
		if (!done.changed)
			return toTaskDetail(ctx, actor, tx, done.task, done.project);
		if (done.events.length > 0)
			await recordEvents(ctx, tx, actor, done.task.id, done.events);
		await emitMergedDescriptions(ctx, tx, actor, [done]);
		announce(tx, taskEvent("updated", done.task, done.project, actor, ctx));
		if (done.parentIds.length > 0)
			await announceTaskIds(tx, ctx, actor, done.parentIds, "updated");
		return withWarnings(
			await toTaskDetail(ctx, actor, tx, done.updated, done.project),
			await wipWarnings(
				tx,
				done.project.id,
				done.updated.statusId !== done.task.statusId
					? [done.updated.statusId]
					: [],
			),
		);
	});
}

/**
 * Applies the same change to 1 to 100 tasks (ids or `KEY-N` references of
 * `opts.workspace`, else of the token's workspace) in ONE transaction: all or
 * nothing, history in one batch, and past 20 tasks one live event per project
 * instead of one per task. A failing task names itself in `details.task`.
 */
export async function updateTasks(
	ctx: Ctx,
	actor: Actor,
	refs: string[],
	patch: UpdateTaskInput,
	opts: TaskToolFields & {
		workspace?: string;
		/** Field values by project id (field ids differ per project); used for tasks of that project. */
		fieldsByProject?: Record<string, FieldValuesInput>;
	} = {},
): Promise<TaskSummaryDTO[]> {
	if (refs.length < 1 || refs.length > MCP_BULK_MAX)
		throw wrongCount(MCP_BULK_MAX);
	const data = parseInput(UpdateTaskInputSchema, patch);
	return runTx(ctx, async (tx) => {
		const seen = new Set<string>();
		const applied: AppliedUpdate[] = [];
		const scope = updateScope(ctx, actor, tx);
		for (const ref of refs) {
			try {
				const row = await resolveTaskAnyRef(tx, actor, ref, opts.workspace);
				if (seen.has(row.id)) continue;
				seen.add(row.id);
				applied.push(
					await applyUpdate(
						ctx,
						actor,
						tx,
						row.id,
						opts.fieldsByProject?.[row.projectId]
							? { ...data, fields: opts.fieldsByProject[row.projectId] }
							: data,
						scope,
						{ assigneeField: opts.fields?.assignees, row },
					),
				);
			} catch (e) {
				throw withDetail(e, { task: ref });
			}
		}
		await notifyTaskUpdates(
			ctx,
			tx,
			actor,
			applied.map((a) => a.notices),
			scope.recipients,
		);
		const changed = applied.filter((a) => a.changed);
		await recordTaskEvents(
			ctx,
			tx,
			actor,
			changed
				.filter((a) => a.events.length > 0)
				.map((a) => ({ taskId: a.task.id, events: a.events })),
		);
		await emitMergedDescriptions(ctx, tx, actor, changed);
		if (changed.length <= BULK_TASK_EVENT_LIMIT) {
			for (const a of changed)
				announce(tx, taskEvent("updated", a.task, a.project, actor, ctx));
			await announceTaskIds(
				tx,
				ctx,
				actor,
				changed.flatMap((a) => a.parentIds),
				"updated",
			);
		} else {
			const projectsTouched = new Map(
				changed.map((a) => [a.project.id, a.project]),
			);
			for (const project of projectsTouched.values())
				announce(tx, projectEvent("updated", project, actor, ctx));
		}
		const byProject = new Map<
			string,
			{ project: ProjectRow; rows: TaskRow[] }
		>();
		for (const a of applied) {
			const group = byProject.get(a.project.id) ?? {
				project: a.project,
				rows: [],
			};
			group.rows.push(a.updated);
			byProject.set(a.project.id, group);
		}
		const summaries = new Map<string, TaskSummaryDTO>();
		for (const { project, rows } of byProject.values()) {
			const showMilestone = await canSeeMilestones(
				ctx,
				actor,
				project.workspaceId,
				tx,
			);
			for (const one of await toTaskSummaries(tx, rows, project, showMilestone))
				summaries.set(one.id, one);
		}
		// One warning per column that this call filled past its limit; each task that entered it carries it.
		const warningsOf = new Map<string, TaskWarning[]>();
		for (const { project } of byProject.values()) {
			const entered = applied
				.filter(
					(a) =>
						a.project.id === project.id &&
						a.updated.statusId !== a.task.statusId,
				)
				.map((a) => a.updated.statusId);
			for (const w of await wipWarnings(tx, project.id, entered))
				warningsOf.set(w.statusId, [w]);
		}
		const out = applied.flatMap((a) => {
			const one = summaries.get(a.updated.id);
			if (!one) return [];
			const own =
				a.updated.statusId !== a.task.statusId
					? warningsOf.get(a.updated.statusId)
					: undefined;
			return own ? [withWarnings(one, own)] : [one];
		});
		return withClaims(tx, out, ctx.now());
	});
}

/**
 * `statusCategory` (workspace board) becomes a `statusId`: the first status by position of that
 * category in the task's project, or its own status when it is already in the category.
 */
async function resolveCategory(
	tx: Tx,
	projectId: string,
	task: TaskRow,
	data: MoveTaskInput,
): Promise<MoveTaskInput> {
	const { statusCategory, ...rest } = data;
	if (statusCategory === undefined) return data;
	const list = await projectStatuses(tx, projectId);
	const own = list.find((s) => s.id === task.statusId);
	const target =
		own?.category === statusCategory
			? own
			: list.find((s) => s.category === statusCategory);
	if (!target)
		throw new OcicatError(
			"validation",
			{
				es: "Este proyecto no tiene ningún estado de esa categoría",
				en: "This project has no status in that category",
			},
			{ field: "statusCategory" },
		);
	return { ...rest, statusId: target.id };
}

/** Where a move puts the task: `beforeTaskId` and `atStart` become the "after" form the rest of `moveTask` works with. */
async function placeOf(
	tx: Tx,
	projectId: string,
	task: TaskRow,
	data: MoveTaskInput,
): Promise<
	"same" | { statusId?: string; afterTaskId?: string | null; atEnd?: true }
> {
	if (data.atStart) {
		return {
			...(data.statusId !== undefined ? { statusId: data.statusId } : {}),
			afterTaskId: null,
		};
	}
	if (data.beforeTaskId === undefined) {
		// `after` without a status: the reference's column decides it, like `before`.
		if (typeof data.afterTaskId === "string" && data.statusId === undefined) {
			const [ref] = await tx
				.select({ statusId: tasks.statusId })
				.from(tasks)
				.where(
					and(
						eq(tasks.id, data.afterTaskId),
						eq(tasks.projectId, projectId),
						isNull(tasks.deletedAt),
					),
				)
				.limit(1);
			if (!ref)
				throw new OcicatError(
					"validation",
					{
						es: "La tarea de referencia no está en este proyecto",
						en: "The reference task is not in this project",
					},
					{ field: "afterTaskId" },
				);
			return { statusId: ref.statusId, afterTaskId: data.afterTaskId };
		}
		return {
			...(data.statusId !== undefined ? { statusId: data.statusId } : {}),
			...(data.afterTaskId !== undefined
				? { afterTaskId: data.afterTaskId }
				: {}),
			...(data.atEnd ? { atEnd: true as const } : {}),
		};
	}
	if (data.beforeTaskId === task.id) return "same";
	const [ref] = await tx
		.select({ statusId: tasks.statusId, rank: tasks.rank })
		.from(tasks)
		.where(
			and(
				eq(tasks.id, data.beforeTaskId),
				eq(tasks.projectId, projectId),
				isNull(tasks.deletedAt),
			),
		)
		.limit(1);
	if (!ref)
		throw new OcicatError(
			"validation",
			{
				es: "La tarea de referencia no está en este proyecto",
				en: "The reference task is not in this project",
			},
			{ field: "beforeTaskId" },
		);
	if (data.statusId !== undefined && data.statusId !== ref.statusId)
		throw new OcicatError(
			"validation",
			{
				es: "La tarea de referencia está en otra columna que el estado pedido",
				en: "The reference task is in a different column from the requested status",
			},
			{ field: "statusId" },
		);
	const [prev] = await tx
		.select({ id: tasks.id })
		.from(tasks)
		.where(
			and(
				eq(tasks.projectId, projectId),
				eq(tasks.statusId, ref.statusId),
				isNull(tasks.deletedAt),
				lt(tasks.rank, ref.rank),
				ne(tasks.id, task.id),
			),
		)
		.orderBy(desc(tasks.rank))
		.limit(1);
	return { statusId: ref.statusId, afterTaskId: prev?.id ?? null };
}

/**
 * The rank a `keepStatus` move gives: right next to the neighbour in the project-wide order, whatever
 * its status (only a live task of this project counts). "same" when the task is already there.
 */
async function keepStatusRank(
	tx: Tx,
	projectId: string,
	task: TaskRow,
	data: MoveTaskInput,
): Promise<string | "same"> {
	const live = and(
		eq(tasks.projectId, projectId),
		isNull(tasks.deletedAt),
		ne(tasks.id, task.id),
	);
	const others = and(eq(tasks.projectId, projectId), ne(tasks.id, task.id));
	const rankOf = async (id: string, field: string) => {
		const [ref] = await tx
			.select({ rank: tasks.rank })
			.from(tasks)
			.where(
				and(
					eq(tasks.id, id),
					eq(tasks.projectId, projectId),
					isNull(tasks.deletedAt),
				),
			)
			.limit(1);
		if (!ref)
			throw new OcicatError(
				"validation",
				{
					es: "La tarea de referencia no está en este proyecto",
					en: "The reference task is not in this project",
				},
				{ field },
			);
		return ref.rank;
	};
	const firstAfter = async (rank: string, where: typeof live) => {
		const [row] = await tx
			.select({ id: tasks.id, rank: tasks.rank })
			.from(tasks)
			.where(and(where, gt(tasks.rank, rank)))
			.orderBy(asc(tasks.rank))
			.limit(1);
		return row;
	};
	const lastBefore = async (rank: string, where: typeof live) => {
		const [row] = await tx
			.select({ id: tasks.id, rank: tasks.rank })
			.from(tasks)
			.where(and(where, lt(tasks.rank, rank)))
			.orderBy(desc(tasks.rank))
			.limit(1);
		return row;
	};
	if (data.atEnd) {
		if (!(await firstAfter(task.rank, live))) return "same";
		return rankAtEnd(tx, projectId);
	}
	if (data.beforeTaskId !== undefined) {
		if (data.beforeTaskId === task.id) return "same";
		const ref = await rankOf(data.beforeTaskId, "beforeTaskId");
		if ((await firstAfter(task.rank, live))?.rank === ref) return "same";
		const prev = await lastBefore(ref, others);
		return generateKeyBetween(prev?.rank ?? null, ref);
	}
	if (typeof data.afterTaskId === "string") {
		if (data.afterTaskId === task.id) return "same";
		const ref = await rankOf(data.afterTaskId, "afterTaskId");
		if ((await lastBefore(task.rank, live))?.rank === ref) return "same";
		const next = await firstAfter(ref, others);
		return generateKeyBetween(ref, next?.rank ?? null);
	}
	// `atStart` or `afterTaskId: null`: the top of the whole project.
	if (!(await lastBefore(task.rank, live))) return "same";
	const [first] = await tx
		.select({ rank: tasks.rank })
		.from(tasks)
		.where(others)
		.orderBy(asc(tasks.rank))
		.limit(1);
	return generateKeyBetween(null, first?.rank ?? null);
}

export async function moveTask(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	input: MoveTaskInput,
): Promise<TaskSummaryDTO> {
	const parsed = parseInput(MoveTaskInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.write",
			tx,
		);
		const data = await resolveCategory(tx, project.id, task, parsed);
		const summary = async (row: TaskRow) => {
			const showMilestone = await canSeeMilestones(
				ctx,
				actor,
				project.workspaceId,
				tx,
			);
			const [one] = await toTaskSummaries(tx, [row], project, showMilestone);
			if (!one)
				throw new OcicatError("not_found", {
					es: "No encontramos esa tarea",
					en: "We could not find that task",
				});
			return one;
		};
		if (data.keepStatus) {
			const rank = await keepStatusRank(tx, project.id, task, data);
			if (rank === "same") return summary(task);
			try {
				await tx.update(tasks).set({ rank }).where(eq(tasks.id, task.id));
			} catch (e) {
				if (isUniqueViolation(e))
					throw new OcicatError("conflict", {
						es: "Prueba de nuevo: otra persona movió tareas a la vez",
						en: "Try again: someone else moved tasks at the same time",
					});
				throw e;
			}
			announce(tx, taskEvent("moved", task, project, actor, ctx));
			return summary({ ...task, rank });
		}
		const place = await placeOf(tx, project.id, task, data);
		if (place === "same") return summary(task);
		const targetId = place.statusId ?? task.statusId;
		const list = await projectStatuses(tx, project.id);
		const target = list.find((s) => s.id === targetId);
		if (!target) throw invalidStatus(list);
		if (place.afterTaskId === task.id) return summary(task);
		// No position asked: only the status changes and the task keeps its place in the order.
		const statusOnly = place.afterTaskId === undefined && !place.atEnd;
		if (statusOnly && target.id === task.statusId) return summary(task);
		if (place.atEnd && target.id === task.statusId) {
			const [after] = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(
					and(
						eq(tasks.projectId, project.id),
						eq(tasks.statusId, target.id),
						isNull(tasks.deletedAt),
						gt(tasks.rank, task.rank),
					),
				)
				.limit(1);
			if (!after) return summary(task);
		} else if (target.id === task.statusId && !place.atEnd) {
			// Already there: the live task right before it in the column is the
			// requested reference (or there is none and it goes to the top).
			const [before] = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(
					and(
						eq(tasks.projectId, project.id),
						eq(tasks.statusId, target.id),
						isNull(tasks.deletedAt),
						lt(tasks.rank, task.rank),
					),
				)
				.orderBy(desc(tasks.rank))
				.limit(1);
			if ((before?.id ?? null) === (place.afterTaskId ?? null))
				return summary(task);
		}
		const rank = statusOnly
			? task.rank
			: place.atEnd
				? await rankAtEnd(tx, project.id)
				: await rankAfter(
						tx,
						project.id,
						target.id,
						place.afterTaskId ?? null,
						task.id,
					);
		const { row, warnings } = await changeStatusInTx(
			ctx,
			actor,
			tx,
			task,
			project,
			target,
			{
				rank,
				fromName: list.find((s) => s.id === task.statusId)?.name ?? "",
			},
		);
		return withWarnings(await summary(row), warnings);
	});
}

/**
 * Puts a task the caller loaded for writing (inside `tx`) in `target`, and at
 * `opts.rank` when given (its place otherwise). A change of status writes its
 * history (with `opts.source` when an outside source made it), tells the
 * followers, releases an agent's claim on a closing task and answers the WIP
 * warnings of the target column; the move is announced live either way.
 * Shared by `moveTask` and GitHub's moves (`githubEvents.ts`).
 */
export async function changeStatusInTx(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	task: TaskRow,
	project: ProjectRow,
	target: StatusRow,
	opts: { rank?: string; fromName?: string; source?: StatusEventSource } = {},
): Promise<{ row: TaskRow; warnings: TaskWarning[] }> {
	const statusChanged = target.id !== task.statusId;
	const now = ctx.now();
	const changes: Partial<typeof tasks.$inferInsert> = {
		rank: opts.rank ?? task.rank,
	};
	if (statusChanged) {
		changes.statusId = target.id;
		changes.completedAt = completedAtFor(
			target.category as StatusCategory,
			task.completedAt,
			now,
		);
		changes.updatedAt = now;
	}
	try {
		await tx.update(tasks).set(changes).where(eq(tasks.id, task.id));
	} catch (e) {
		if (isUniqueViolation(e))
			throw new OcicatError("conflict", {
				es: "Prueba de nuevo: otra persona movió tareas a la vez",
				en: "Try again: someone else moved tasks at the same time",
			});
		throw e;
	}
	if (statusChanged) {
		const fromName =
			opts.fromName ??
			(
				await tx
					.select({ name: statuses.name })
					.from(statuses)
					.where(eq(statuses.id, task.statusId))
					.limit(1)
			)[0]?.name ??
			"";
		await recordEvents(ctx, tx, actor, task.id, [
			statusEvent(
				{ id: task.statusId, name: fromName },
				target,
				task.completedAt,
				opts.source,
			),
		]);
		await notifyStatusChange(ctx, tx, actor, task, project, target.category);
		await releaseClaimsIfClosing(tx, [task.id], target.category);
	}
	announce(tx, taskEvent("moved", task, project, actor, ctx));
	return {
		row: { ...task, ...changes } as TaskRow,
		warnings: statusChanged
			? await wipWarnings(tx, project.id, [target.id])
			: [],
	};
}

/** Soft-deletes a task the caller already loaded and checked inside `tx`. */
export async function softDeleteLoaded(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	task: TaskRow,
	project: ProjectRow,
	event: EventInput = { kind: "deleted", data: {} },
	announceNow = true,
): Promise<void> {
	const now = ctx.now();
	await tx
		.update(tasks)
		.set({ deletedAt: now, updatedAt: now })
		.where(eq(tasks.id, task.id));
	await releaseClaims(tx, [task.id]);
	await recordEvents(ctx, tx, actor, task.id, [event]);
	if (!announceNow) return;
	announce(tx, taskEvent("deleted", task, project, actor, ctx));
	await announceTaskIds(tx, ctx, actor, [task.parentId], "updated");
}

export async function deleteTask(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.write",
			tx,
		);
		// Whatever arrives with a token (MCP or REST) may delete only when the
		// workspace allows it; people on the web are never held back.
		if (actor.kind === "user" && actor.token) {
			const [ws] = await tx
				.select({ allow: workspaces.mcpAllowDelete })
				.from(workspaces)
				.where(eq(workspaces.id, project.workspaceId))
				.limit(1);
			if (!ws?.allow)
				throw new OcicatError("forbidden", {
					es: "Borrar tareas con un token está desactivado en este espacio; una persona administradora puede activarlo en los ajustes",
					en: "Deleting tasks with a token is turned off in this workspace; an administrator can turn it on in the settings",
				});
		}
		await softDeleteLoaded(ctx, actor, tx, task, project);
	});
}

/**
 * A deleted (or live) task of the workspace by id or `KEY-N`, for a caller that
 * wants to restore it. Without the right to write in its project, it is as
 * missing as a task that never existed.
 */
export async function findDeletedTask(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	ref: string,
): Promise<TaskRow> {
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	try {
		const row = await resolveTask(ctx.db, ws.id, ref, { includeDeleted: true });
		return (
			await loadTaskFor(ctx, actor, row.id, "project.write", ctx.db, {
				includeDeleted: true,
			})
		).task;
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw new OcicatError(
				"validation",
				{
					es: `No encontramos la tarea «${ref.trim()}»`,
					en: `We could not find the task “${ref.trim()}”`,
				},
				{ field: "issue", valid: [] },
			);
		throw e;
	}
}

export async function restoreTask(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
): Promise<TaskDetailDTO> {
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.write",
			tx,
			{ includeDeleted: true },
		);
		if (task.deletedAt === null)
			return toTaskDetail(ctx, actor, tx, task, project);
		const now = ctx.now();
		await tx
			.update(tasks)
			.set({ deletedAt: null, updatedAt: now })
			.where(eq(tasks.id, task.id));
		await recordEvents(ctx, tx, actor, task.id, [
			{ kind: "restored", data: {} },
		]);
		announce(tx, taskEvent("restored", task, project, actor, ctx));
		await announceTaskIds(tx, ctx, actor, [task.parentId], "updated");
		return toTaskDetail(
			ctx,
			actor,
			tx,
			{ ...task, deletedAt: null, updatedAt: now },
			project,
		);
	});
}
