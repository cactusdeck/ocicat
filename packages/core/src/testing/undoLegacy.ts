// Copia congelada de undo.ts en 807e7ab. No se edita. Guarda de equivalencia
// hasta la próxima versión mayor; un cambio de comportamiento deliberado del
// deshacer se hace en los dos lados y se explica en el ledger.
// (`git show 807e7ab:packages/core/src/services/undo.ts`: solo cambian las
// rutas de los imports y los dos nombres exportados del final. No se exporta
// desde index.ts.)

import {
	MAX_ASSIGNEES,
	MAX_LABELS,
	normalizeSearch,
	PulsoError,
	type StatusCategory,
	type TaskType,
	UNDO_SESSION_MAX,
	UNDOABLE_EVENT_KINDS,
	UndoInput,
} from "@cactusdeck/pulso-shared";
import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNull,
	ne,
	notLike,
	or,
	type SQL,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	commentReactions,
	comments,
	customFieldOptions,
	customFields,
	labels,
	projects,
	statuses,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
	webhookDeliveries,
} from "../db/schema";
import { runTx, savepoint } from "../db/tx";
import type { Tx } from "../db/types";
import { can } from "../policy";
import { assertAssignable } from "../services/assignable";
import { releaseClaimsIfClosing } from "../services/claims";
import { assertValidCycle } from "../services/cycleRules";
import {
	type EventInput,
	labelRemovedEvent,
	newOrderedId,
	recordEvents,
	statusEvent,
} from "../services/events";
import { readFieldValues, writeFieldValue } from "../services/fieldValues";
import { assertValidMilestone } from "../services/milestoneRules";
import { projectResource } from "../services/projects";
import {
	announce,
	announceTaskIds,
	BULK_TASK_EVENT_LIMIT,
	commentsEvent,
	projectEvent,
	taskEvent,
} from "../services/realtime";
import { UNDO_MARK, undoableSessionEvents } from "../services/sessionUndoScope";
import { completedAtFor } from "../services/statuses";
import {
	createTaskAccess,
	loadTaskFor,
	type TaskAccess,
	type TaskRow,
} from "../services/taskReads";
import {
	assertValidEpic,
	assertValidParent,
	isLiveEpic,
	softDeleteLoaded,
} from "../services/tasks";
import { parseInput } from "../services/validate";
import { queueAgentWakeups } from "../services/wakeups";

export type UndoReason = "changed_since" | "not_undoable" | "forbidden";

/**
 * The closed list of history events an undo may reverse. Everything else
 * (attachments, deleted, restored, the events an undo itself writes) is
 * `not_undoable`. How "the value is still the one the event left" is decided
 * for each kind is in the handler below and in the task-6 report.
 */
export const UNDOABLE_KINDS = UNDOABLE_EVENT_KINDS;
type UndoableKind = (typeof UNDOABLE_KINDS)[number];

type EventRow = typeof taskEvents.$inferSelect;
type Outcome = { ok: true } | { ok: false; reason: UndoReason };
const ok: Outcome = { ok: true };
const no = (reason: UndoReason): Outcome => ({ ok: false, reason });

function parseData(json: string): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(json);
		return typeof v === "object" && v !== null && !Array.isArray(v)
			? (v as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

const isUndoEvent = (row: EventRow) => "undoOf" in parseData(row.data);

/** What one undo did; the caller announces it after the whole group succeeded. */
interface Applied {
	touched: Set<string>;
	comments: { task: TaskRow; project: ProjectOf }[];
	deleted: { task: TaskRow; project: ProjectOf }[];
}

type ProjectOf = Awaited<ReturnType<typeof loadTaskFor>>["project"];

/** The events one undo writes: the first one's id is what `undone_by` points to. */
class Emit {
	readonly firstId: string;
	private readonly entries: { taskId: string; event: EventInput }[] = [];
	constructor(
		ctx: Ctx,
		private readonly sourceId: string,
	) {
		this.firstId = newOrderedId(ctx);
	}
	add(taskId: string, kind: EventInput["kind"], data: Record<string, unknown>) {
		this.entries.push({
			taskId,
			event: {
				kind,
				data: { ...data, undoOf: this.sourceId },
				...(this.entries.length === 0 ? { id: this.firstId } : {}),
			},
		});
	}
	get empty() {
		return this.entries.length === 0;
	}
	async flush(ctx: Ctx, tx: Tx, actor: Actor) {
		for (const { taskId, event } of this.entries)
			await recordEvents(ctx, tx, actor, taskId, [event]);
	}
}

interface Env {
	ctx: Ctx;
	actor: Actor;
	tx: Tx;
	row: EventRow;
	data: Record<string, unknown>;
	task: TaskRow;
	project: ProjectOf;
	emit: Emit;
	applied: Applied;
}

type Scalar = {
	column:
		| "title"
		| "description"
		| "priority"
		| "estimate"
		| "startDate"
		| "dueDate"
		| "parentId"
		| "type"
		| "epicId"
		| "cycleId"
		| "milestoneId"
		| "primaryAssigneeId";
	string?: boolean;
};

const SCALARS: Record<string, Scalar> = {
	title: { column: "title", string: true },
	description: { column: "description", string: true },
	priority: { column: "priority", string: true },
	estimate: { column: "estimate" },
	start_date: { column: "startDate" },
	due_date: { column: "dueDate" },
	parent: { column: "parentId" },
	type: { column: "type", string: true },
	epic: { column: "epicId" },
	cycle: { column: "cycleId" },
	milestone: { column: "milestoneId" },
	primary_assignee: { column: "primaryAssigneeId" },
};

const sameValue = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/** title, description, priority, estimate, dates, parent, primary assignee: restore `from` if the column still holds `to`. */
async function undoScalar(env: Env, kind: string): Promise<Outcome> {
	const spec = SCALARS[kind];
	if (!spec || !("from" in env.data) || !("to" in env.data))
		return no("not_undoable");
	const { column } = spec;
	const current = env.task[column];
	// changed_since: the column no longer holds the value this event wrote.
	if (!sameValue(current, env.data.to)) return no("changed_since");
	const from = env.data.from ?? null;
	const { tx, task } = env;
	if (column === "startDate" || column === "dueDate") {
		const start = column === "startDate" ? from : task.startDate;
		const due = column === "dueDate" ? from : task.dueDate;
		if (typeof start === "string" && typeof due === "string" && start > due)
			return no("changed_since");
	}
	if (column === "parentId" && typeof from === "string") {
		try {
			await assertValidParent(tx, task, from);
		} catch (e) {
			if (e instanceof PulsoError) return no("changed_since");
			throw e;
		}
	}
	if (column === "epicId" && typeof from === "string") {
		try {
			await assertValidEpic(
				tx,
				{
					id: task.id,
					projectId: task.projectId,
					type: task.type as TaskType,
				},
				from,
			);
		} catch (e) {
			if (e instanceof PulsoError) return no("not_undoable");
			throw e;
		}
	}
	if (column === "cycleId" && typeof from === "string") {
		// The cycle it came from may be closed or gone by now.
		try {
			await assertValidCycle(tx, task.projectId, from);
		} catch (e) {
			if (e instanceof PulsoError) return no("not_undoable");
			throw e;
		}
	}
	if (column === "milestoneId" && typeof from === "string") {
		// The milestone it came from may be closed or gone by now.
		try {
			await assertValidMilestone(tx, env.project.workspaceId, from);
		} catch (e) {
			if (e instanceof PulsoError) return no("not_undoable");
			throw e;
		}
	}
	// Back to epic drops a link to an epic in the trash (it shows as no epic).
	let dropDeadEpic = false;
	if (column === "type" && typeof from === "string") {
		// Back to epic needs no epic of its own; away from epic needs no linked tasks.
		if (from === "epic" && task.epicId !== null) {
			if (await isLiveEpic(tx, task.epicId)) return no("not_undoable");
			dropDeadEpic = true;
		}
		if (task.type === "epic") {
			const [linked] = await tx
				.select({ n: count() })
				.from(tasks)
				.where(and(eq(tasks.epicId, task.id), isNull(tasks.deletedAt)));
			if ((linked?.n ?? 0) > 0) return no("not_undoable");
		}
	}
	if (column === "primaryAssigneeId" && typeof from === "string") {
		const [still] = await tx
			.select({ userId: taskAssignees.userId })
			.from(taskAssignees)
			.where(
				and(eq(taskAssignees.taskId, task.id), eq(taskAssignees.userId, from)),
			)
			.limit(1);
		if (!still) return no("changed_since");
	}
	const changes: Partial<typeof tasks.$inferInsert> = {
		[column]: from,
		updatedAt: env.ctx.now(),
	};
	if (column === "title" && typeof from === "string")
		changes.searchText = normalizeSearch(from);
	if (dropDeadEpic) changes.epicId = null;
	await tx.update(tasks).set(changes).where(eq(tasks.id, task.id));
	env.emit.add(task.id, kind as EventInput["kind"], {
		from: current,
		to: from,
	});
	env.applied.touched.add(task.id);
	if (column === "parentId") {
		// Both parents' sub-task counts move.
		for (const id of [current, from])
			if (typeof id === "string") env.applied.touched.add(id);
	}
	return ok;
}

/** A custom field value: back to `from` if it still holds `to`; `not_undoable` once the field (or the option) is gone. */
async function undoField(env: Env): Promise<Outcome> {
	const { tx, task, data, ctx } = env;
	const fieldId = typeof data.fieldId === "string" ? data.fieldId : null;
	if (!fieldId || !("from" in data) || !("to" in data))
		return no("not_undoable");
	const [def] = await tx
		.select()
		.from(customFields)
		.where(
			and(
				eq(customFields.id, fieldId),
				eq(customFields.projectId, task.projectId),
			),
		)
		.limit(1);
	if (!def) return no("not_undoable");
	const current = (await readFieldValues(tx, task.id))[fieldId] ?? null;
	if (!sameValue(current, data.to)) return no("changed_since");
	const from =
		typeof data.from === "string" || typeof data.from === "number"
			? data.from
			: null;
	if (def.kind === "select" && typeof from === "string") {
		const [option] = await tx
			.select({ id: customFieldOptions.id })
			.from(customFieldOptions)
			.where(
				and(
					eq(customFieldOptions.id, from),
					eq(customFieldOptions.fieldId, fieldId),
				),
			)
			.limit(1);
		if (!option) return no("not_undoable");
	}
	if (def.kind === "person" && typeof from === "string") {
		try {
			await assertAssignable(ctx, tx, env.project, [from]);
		} catch (e) {
			if (e instanceof PulsoError) return no("changed_since");
			throw e;
		}
	}
	await writeFieldValue(ctx, tx, task.id, fieldId, def.kind, from);
	await tx
		.update(tasks)
		.set({ updatedAt: ctx.now() })
		.where(eq(tasks.id, task.id));
	env.emit.add(task.id, "field", {
		fieldId,
		name: def.name,
		kind: def.kind,
		from: current,
		to: from,
	});
	env.applied.touched.add(task.id);
	return ok;
}

async function undoStatus(env: Env): Promise<Outcome> {
	const { tx, task, project, data } = env;
	const to = typeof data.to === "string" ? data.to : null;
	const from = typeof data.from === "string" ? data.from : null;
	if (!to || !from) return no("not_undoable");
	const [origin] = await tx
		.select()
		.from(statuses)
		.where(and(eq(statuses.id, from), eq(statuses.projectId, project.id)))
		.limit(1);
	// The status the task came from was deleted: there is nowhere to go back to.
	if (!origin) return no("not_undoable");
	if (task.statusId !== to) return no("changed_since");
	const [now] = await tx
		.select()
		.from(statuses)
		.where(eq(statuses.id, task.statusId))
		.limit(1);
	const at = env.ctx.now();
	await tx
		.update(tasks)
		.set({
			statusId: origin.id,
			completedAt: completedAtFor(
				origin.category as StatusCategory,
				typeof data.fromCompletedAt === "number"
					? data.fromCompletedAt
					: task.completedAt,
				at,
			),
			updatedAt: at,
		})
		.where(eq(tasks.id, task.id));
	const e = statusEvent(
		{ id: task.statusId, name: now?.name ?? "" },
		{ id: origin.id, name: origin.name },
	);
	env.emit.add(task.id, "status", e.data);
	await releaseClaimsIfClosing(tx, [task.id], origin.category);
	env.applied.touched.add(task.id);
	return ok;
}

async function currentAssignees(tx: Tx, taskId: string): Promise<string[]> {
	const rows = await tx
		.select({ userId: taskAssignees.userId })
		.from(taskAssignees)
		.where(eq(taskAssignees.taskId, taskId))
		.orderBy(asc(taskAssignees.createdAt), asc(taskAssignees.userId));
	return rows.map((r) => r.userId);
}

async function undoAssigneeAdded(env: Env): Promise<Outcome> {
	const { tx, task, data } = env;
	const userId = typeof data.userId === "string" ? data.userId : null;
	if (!userId) return no("not_undoable");
	if (!(await currentAssignees(tx, task.id)).includes(userId))
		return no("changed_since");
	await tx
		.delete(taskAssignees)
		.where(
			and(eq(taskAssignees.taskId, task.id), eq(taskAssignees.userId, userId)),
		);
	// The agent was woken (or about to be) for an assignment that no longer stands.
	await tx
		.delete(webhookDeliveries)
		.where(
			and(
				eq(webhookDeliveries.taskId, task.id),
				eq(webhookDeliveries.userId, userId),
				eq(webhookDeliveries.state, "pending"),
			),
		);
	env.emit.add(task.id, "assignee_removed", { userId });
	const set: Partial<typeof tasks.$inferInsert> = { updatedAt: env.ctx.now() };
	if (task.primaryAssigneeId === userId) {
		set.primaryAssigneeId = null;
		env.emit.add(task.id, "primary_assignee", { from: userId, to: null });
	}
	await tx.update(tasks).set(set).where(eq(tasks.id, task.id));
	env.applied.touched.add(task.id);
	return ok;
}

async function undoAssigneeRemoved(env: Env): Promise<Outcome> {
	const { tx, task, data, ctx, actor, project } = env;
	const userId = typeof data.userId === "string" ? data.userId : null;
	if (!userId) return no("not_undoable");
	const current = await currentAssignees(tx, task.id);
	if (current.includes(userId) || current.length >= MAX_ASSIGNEES)
		return no("changed_since");
	try {
		await assertAssignable(ctx, tx, project, [userId]);
	} catch (e) {
		if (e instanceof PulsoError) return no("changed_since");
		throw e;
	}
	const now = ctx.now();
	await tx
		.insert(taskAssignees)
		.values({ taskId: task.id, userId, createdAt: now });
	await tx.update(tasks).set({ updatedAt: now }).where(eq(tasks.id, task.id));
	await queueAgentWakeups(ctx, tx, actor, task, project, [userId]);
	env.emit.add(task.id, "assignee_added", { userId });
	env.applied.touched.add(task.id);
	return ok;
}

async function labelsOf(tx: Tx, taskId: string): Promise<string[]> {
	const rows = await tx
		.select({ labelId: taskLabels.labelId })
		.from(taskLabels)
		.where(eq(taskLabels.taskId, taskId));
	return rows.map((r) => r.labelId);
}

async function undoLabelAdded(env: Env): Promise<Outcome> {
	const { tx, task, data } = env;
	const labelId = typeof data.labelId === "string" ? data.labelId : null;
	if (!labelId) return no("not_undoable");
	if (!(await labelsOf(tx, task.id)).includes(labelId))
		return no("changed_since");
	const [label] = await tx
		.select({ id: labels.id, name: labels.name })
		.from(labels)
		.where(eq(labels.id, labelId))
		.limit(1);
	await tx
		.delete(taskLabels)
		.where(
			and(eq(taskLabels.taskId, task.id), eq(taskLabels.labelId, labelId)),
		);
	await tx
		.update(tasks)
		.set({ updatedAt: env.ctx.now() })
		.where(eq(tasks.id, task.id));
	const removed = labelRemovedEvent({ id: labelId, name: label?.name ?? "" });
	env.emit.add(task.id, "label_removed", removed.data);
	env.applied.touched.add(task.id);
	return ok;
}

async function undoLabelRemoved(env: Env): Promise<Outcome> {
	const { tx, task, data, project } = env;
	const labelId = typeof data.labelId === "string" ? data.labelId : null;
	if (!labelId) return no("not_undoable");
	const current = await labelsOf(tx, task.id);
	if (current.includes(labelId) || current.length >= MAX_LABELS)
		return no("changed_since");
	const [label] = await tx
		.select({ id: labels.id })
		.from(labels)
		.where(
			and(eq(labels.id, labelId), eq(labels.workspaceId, project.workspaceId)),
		)
		.limit(1);
	if (!label) return no("changed_since");
	await tx.insert(taskLabels).values({ taskId: task.id, labelId });
	await tx
		.update(tasks)
		.set({ updatedAt: env.ctx.now() })
		.where(eq(tasks.id, task.id));
	env.emit.add(task.id, "label_added", { labelId });
	env.applied.touched.add(task.id);
	return ok;
}

/** The relation row an event of `task` talks about, if it still exists. */
async function relationOf(env: Env) {
	const { tx, task, data } = env;
	const other = typeof data.taskId === "string" ? data.taskId : null;
	const type = typeof data.type === "string" ? data.type : null;
	const outgoing = data.direction === "outgoing";
	if (!other || !type || (!outgoing && data.direction !== "incoming"))
		return null;
	const from = outgoing ? task.id : other;
	const to = outgoing ? other : task.id;
	const [rel] = await tx
		.select()
		.from(taskRelations)
		.where(
			and(
				eq(taskRelations.fromTaskId, from),
				eq(taskRelations.toTaskId, to),
				eq(taskRelations.type, type),
			),
		)
		.limit(1);
	return { other, type, from, to, rel: rel ?? null };
}

async function liveTaskId(tx: Tx, id: string): Promise<boolean> {
	const [t] = await tx
		.select({ deletedAt: tasks.deletedAt })
		.from(tasks)
		.where(eq(tasks.id, id))
		.limit(1);
	return !!t && t.deletedAt === null;
}

async function undoRelationAdded(env: Env): Promise<Outcome> {
	const { tx, task } = env;
	const info = await relationOf(env);
	if (!info) return no("not_undoable");
	if (!info.rel) return no("changed_since");
	await tx.delete(taskRelations).where(eq(taskRelations.id, info.rel.id));
	const outgoing = info.from === task.id;
	env.emit.add(task.id, "relation_removed", {
		type: info.type,
		taskId: info.other,
		direction: outgoing ? "outgoing" : "incoming",
	});
	if (await liveTaskId(tx, info.other)) {
		env.emit.add(info.other, "relation_removed", {
			type: info.type,
			taskId: task.id,
			direction: outgoing ? "incoming" : "outgoing",
		});
		env.applied.touched.add(info.other);
	}
	env.applied.touched.add(task.id);
	return ok;
}

async function undoRelationRemoved(env: Env): Promise<Outcome> {
	const { tx, task, ctx, actor } = env;
	const info = await relationOf(env);
	if (!info) return no("not_undoable");
	if (!(await liveTaskId(tx, info.other))) return no("changed_since");
	try {
		await loadTaskFor(ctx, actor, info.other, "project.read", tx);
	} catch (e) {
		if (e instanceof PulsoError) return no("changed_since");
		throw e;
	}
	// Any relation of that type between the two, in either direction, blocks it
	// (the same rule `addRelation` applies).
	const [existing] = await tx
		.select({ id: taskRelations.id })
		.from(taskRelations)
		.where(
			and(
				eq(taskRelations.type, info.type),
				or(
					and(
						eq(taskRelations.fromTaskId, info.from),
						eq(taskRelations.toTaskId, info.to),
					),
					and(
						eq(taskRelations.fromTaskId, info.to),
						eq(taskRelations.toTaskId, info.from),
					),
				),
			),
		)
		.limit(1);
	if (existing) return no("changed_since");
	await tx.insert(taskRelations).values({
		id: ctx.newId(),
		fromTaskId: info.from,
		toTaskId: info.to,
		type: info.type,
		createdBy: actor.kind === "user" ? actor.userId : null,
		createdAt: ctx.now(),
	});
	const outgoing = info.from === task.id;
	env.emit.add(task.id, "relation_added", {
		type: info.type,
		taskId: info.other,
		direction: outgoing ? "outgoing" : "incoming",
	});
	env.emit.add(info.other, "relation_added", {
		type: info.type,
		taskId: task.id,
		direction: outgoing ? "incoming" : "outgoing",
	});
	env.applied.touched.add(task.id);
	env.applied.touched.add(info.other);
	return ok;
}

/**
 * `created` -> soft-delete the task through the internal path (no
 * `mcp_allow_delete` check). Allowed only if nobody else touched the task
 * after: no later event of another actor that is not itself undone.
 */
async function undoCreated(env: Env): Promise<Outcome> {
	const { tx, task, project, row, ctx, actor } = env;
	const later = await tx
		.select()
		.from(taskEvents)
		.where(
			and(
				eq(taskEvents.taskId, task.id),
				or(
					gt(taskEvents.createdAt, row.createdAt),
					and(
						eq(taskEvents.createdAt, row.createdAt),
						gt(taskEvents.id, row.id),
					),
				),
				isNull(taskEvents.undoneBy),
			),
		);
	const touchedByOther = later.some(
		(e) => !isUndoEvent(e) && e.actorId !== row.actorId,
	);
	if (touchedByOther) return no("changed_since");
	// Sub-tasks someone else put under it are work this undo would orphan.
	const subs = await tx
		.select({ id: tasks.id })
		.from(tasks)
		.where(
			and(
				eq(tasks.parentId, task.id),
				isNull(tasks.deletedAt),
				row.actorId === null
					? undefined
					: or(isNull(tasks.createdBy), ne(tasks.createdBy, row.actorId)),
			),
		)
		.limit(1);
	if (subs.length > 0) return no("changed_since");
	await softDeleteLoaded(
		ctx,
		actor,
		tx,
		task,
		project,
		{ kind: "deleted", data: { undoOf: row.id }, id: env.emit.firstId },
		false,
	);
	await tx
		.delete(webhookDeliveries)
		.where(
			and(
				eq(webhookDeliveries.taskId, task.id),
				eq(webhookDeliveries.state, "pending"),
			),
		);
	env.applied.deleted.push({ task, project });
	return ok;
}

/** `comment_added` -> delete the comment if it has no edits and no reactions. */
async function undoCommentAdded(env: Env): Promise<Outcome> {
	const { tx, task, project, data, ctx, actor } = env;
	const commentId = typeof data.commentId === "string" ? data.commentId : null;
	if (!commentId) return no("not_undoable");
	const [comment] = await tx
		.select()
		.from(comments)
		.where(and(eq(comments.id, commentId), eq(comments.taskId, task.id)))
		.limit(1);
	if (!comment || comment.editedAt !== null) return no("changed_since");
	const [{ n } = { n: 0 }] = await tx
		.select({ n: count() })
		.from(commentReactions)
		.where(eq(commentReactions.commentId, commentId));
	if (n > 0) return no("changed_since");
	// The same rule as deleting a comment by hand: its author or a workspace admin.
	const own = actor.kind === "user" && comment.authorId === actor.userId;
	if (
		!own &&
		!(await can(
			ctx,
			actor,
			"workspace.manage",
			{ type: "workspace", workspaceId: project.workspaceId },
			tx,
		))
	)
		return no("forbidden");
	await tx.delete(comments).where(eq(comments.id, comment.id));
	env.emit.add(task.id, "comment_removed", { commentId });
	env.applied.comments.push({ task, project });
	return ok;
}

const HANDLERS: Record<UndoableKind, (env: Env) => Promise<Outcome>> = {
	created: undoCreated,
	title: (e) => undoScalar(e, "title"),
	description: (e) => undoScalar(e, "description"),
	status: undoStatus,
	priority: (e) => undoScalar(e, "priority"),
	estimate: (e) => undoScalar(e, "estimate"),
	start_date: (e) => undoScalar(e, "start_date"),
	due_date: (e) => undoScalar(e, "due_date"),
	parent: (e) => undoScalar(e, "parent"),
	type: (e) => undoScalar(e, "type"),
	epic: (e) => undoScalar(e, "epic"),
	cycle: (e) => undoScalar(e, "cycle"),
	milestone: (e) => undoScalar(e, "milestone"),
	field: undoField,
	primary_assignee: (e) => undoScalar(e, "primary_assignee"),
	assignee_added: undoAssigneeAdded,
	assignee_removed: undoAssigneeRemoved,
	label_added: undoLabelAdded,
	label_removed: undoLabelRemoved,
	relation_added: undoRelationAdded,
	relation_removed: undoRelationRemoved,
	comment_added: undoCommentAdded,
};

const eventNotFound = () =>
	new PulsoError("not_found", "No encontramos ese cambio");

/** Most events one session undo touches; a longer run is undone event by event. */
export { UNDO_SESSION_MAX };

/** Thrown inside a group's savepoint to roll it back as a whole. */
class GroupFailed extends Error {
	constructor(readonly outcome: Outcome) {
		super("undo group failed");
	}
}

const sameOrNull = <T>(
	column: Parameters<typeof eq>[0],
	value: T | null,
): SQL => (value === null ? isNull(column) : eq(column, value)) as SQL;

/**
 * Who may undo `row`. Only changes made with a token are undoable (the web is
 * not an agent surface); a token actor may undo only what that same token did;
 * a person on a cookie session, only changes of their own (the token's owner)
 * unless they administer the workspace. Then the usual `project.write`.
 */
async function authorize(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	row: EventRow,
	project: ProjectOf,
	access: TaskAccess,
): Promise<Outcome> {
	const memo = access.memos(project.workspaceId);
	if (actor.kind !== "user") return no("forbidden");
	if (actor.token) {
		// A change made on the web (no token) is not undoable: say that, once the token may write.
		if (row.tokenId !== null && actor.token.id !== row.tokenId)
			return no("forbidden");
	} else if (
		row.actorId !== actor.userId &&
		!(await can(
			ctx,
			actor,
			"workspace.manage",
			{ type: "workspace", workspaceId: project.workspaceId },
			tx,
			memo,
		))
	)
		return no("forbidden");
	if (
		!(await can(
			ctx,
			actor,
			"project.write",
			projectResource(project),
			tx,
			memo,
		))
	)
		return no("forbidden");
	if (actor.token && row.tokenId === null) return no("not_undoable");
	return ok;
}

/**
 * Fields that only make sense together: who is assigned and who is primary,
 * and the start and due dates. Events of one call (same task, instant and
 * origin) in the same family revert as one change. Other kinds revert alone,
 * so two calls landing in the same millisecond never drag each other along.
 */
const FAMILIES: readonly (readonly string[])[] = [
	["assignee_added", "assignee_removed", "primary_assignee"],
	["start_date", "due_date"],
];

async function groupOf(tx: Tx, row: EventRow): Promise<EventRow[]> {
	const family = FAMILIES.find((f) => f.includes(row.kind));
	if (!family) return [row];
	const rows = await tx
		.select()
		.from(taskEvents)
		.where(
			and(
				eq(taskEvents.taskId, row.taskId),
				eq(taskEvents.createdAt, row.createdAt),
				eq(taskEvents.via, row.via),
				sameOrNull(taskEvents.actorId, row.actorId),
				sameOrNull(taskEvents.tokenId, row.tokenId),
				sameOrNull(taskEvents.agentSessionId, row.agentSessionId),
				sameOrNull(taskEvents.clientName, row.clientName),
				inArray(taskEvents.kind, [...family]),
				isNull(taskEvents.undoneBy),
			),
		);
	return rows
		.filter((e) => e.id === row.id || !isUndoEvent(e))
		.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** Kinds whose later events touch the same thing, and the data fields that say which thing. */
const SAME_THING: Record<string, { kinds: string[]; keys: string[] }> = {
	field: { kinds: ["field"], keys: ["fieldId"] },
	assignee_added: {
		kinds: ["assignee_added", "assignee_removed"],
		keys: ["userId"],
	},
	assignee_removed: {
		kinds: ["assignee_added", "assignee_removed"],
		keys: ["userId"],
	},
	label_added: { kinds: ["label_added", "label_removed"], keys: ["labelId"] },
	label_removed: { kinds: ["label_added", "label_removed"], keys: ["labelId"] },
	relation_added: {
		kinds: ["relation_added", "relation_removed"],
		keys: ["type", "taskId"],
	},
	relation_removed: {
		kinds: ["relation_added", "relation_removed"],
		keys: ["type", "taskId"],
	},
};

/**
 * Whether the task's history has a later change to the same field (or the
 * same assignee, label or relation) that is still standing: not undone, not
 * an undo itself and not part of this group. The current value alone cannot
 * tell: A→B, then someone's B→A and A→B again leaves B where the event left
 * it, and undoing would erase that person's last change. Ordered by
 * (created_at, id), the order events are written in.
 */
async function changedLater(
	tx: Tx,
	row: EventRow,
	groupIds: ReadonlySet<string>,
): Promise<boolean> {
	const same = SAME_THING[row.kind] ?? { kinds: [row.kind], keys: [] };
	const later = await tx
		.select()
		.from(taskEvents)
		.where(
			and(
				eq(taskEvents.taskId, row.taskId),
				inArray(taskEvents.kind, same.kinds),
				or(
					gt(taskEvents.createdAt, row.createdAt),
					and(
						eq(taskEvents.createdAt, row.createdAt),
						gt(taskEvents.id, row.id),
					),
				),
				isNull(taskEvents.undoneBy),
			),
		);
	if (later.length === 0) return false;
	const mine = parseData(row.data);
	return later.some((e) => {
		if (groupIds.has(e.id) || isUndoEvent(e)) return false;
		const theirs = parseData(e.data);
		return same.keys.every((k) => theirs[k] === mine[k]);
	});
}

/** Undoes one member inside the group's savepoint `sp`, on fresh task state. */
async function undoMember(
	ctx: Ctx,
	actor: Actor,
	sp: Tx,
	member: EventRow,
	applied: Applied,
	groupIds: ReadonlySet<string>,
	access: TaskAccess,
): Promise<Outcome> {
	const { task, project } = await loadTaskFor(
		ctx,
		actor,
		member.taskId,
		"project.read",
		sp,
		{ includeDeleted: true, access },
	);
	if (task.deletedAt !== null) return no("changed_since");
	// `created` and `comment_added` have their own rules for what came after.
	if (
		member.kind !== "created" &&
		member.kind !== "comment_added" &&
		(await changedLater(sp, member, groupIds))
	)
		return no("changed_since");
	const emit = new Emit(ctx, member.id);
	const outcome = await HANDLERS[member.kind as UndoableKind]({
		ctx,
		actor,
		tx: sp,
		row: member,
		data: parseData(member.data),
		task,
		project,
		emit,
		applied,
	});
	if (!outcome.ok) return outcome;
	// `created` writes its own event through the soft-delete path.
	if (member.kind !== "created") await emit.flush(ctx, sp, actor);
	const marked = await sp
		.update(taskEvents)
		.set({ undoneBy: emit.firstId })
		.where(and(eq(taskEvents.id, member.id), isNull(taskEvents.undoneBy)))
		.returning({ id: taskEvents.id });
	// Writers are serialized, so this cannot happen; if it did, roll everything back.
	if (marked.length === 0)
		throw new PulsoError(
			"conflict",
			"Ese cambio ya se deshizo; inténtalo de nuevo",
		);
	return ok;
}

/**
 * Undoes the event and the events of its call that depend on it (see
 * `FAMILIES`) as ONE change: all of them or none, so fields that depend on
 * each other (primary assignee and who is assigned, start and due dates) come
 * back consistently. Members that depend on a later one are retried once the
 * rest is done. Throws `not_found` for a task the actor cannot read.
 * `access` is what this undo call already checked (an undo changes no access).
 */
async function undoGroup(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	fresh: EventRow,
	touched: Set<string>,
	access: TaskAccess,
): Promise<{ members: EventRow[]; outcome: Outcome }> {
	// Read again inside the transaction: it may have been undone a moment ago.
	const [row] = await tx
		.select()
		.from(taskEvents)
		.where(eq(taskEvents.id, fresh.id))
		.limit(1);
	if (!row) throw eventNotFound();
	const { task, project } = await loadTaskFor(
		ctx,
		actor,
		row.taskId,
		"project.read",
		tx,
		{ includeDeleted: true, access },
	);
	const alone = (outcome: Outcome) => ({ members: [row], outcome });
	const allowed = await authorize(ctx, actor, tx, row, project, access);
	if (!allowed.ok) return alone(allowed);
	if (
		!undoableOrigin(row) ||
		row.undoneBy !== null ||
		isUndoEvent(row) ||
		!(UNDOABLE_KINDS as readonly string[]).includes(row.kind)
	)
		return alone(no("not_undoable"));
	if (task.deletedAt !== null || project.archivedAt !== null)
		return alone(no("changed_since"));
	const members = await groupOf(tx, row);
	const groupIds = new Set(members.map((m) => m.id));
	const applied: Applied = {
		touched: new Set(),
		comments: [],
		deleted: [],
	};
	try {
		await savepoint(tx, async (sp) => {
			let remaining = members;
			let last: Outcome = no("changed_since");
			while (remaining.length > 0) {
				const next: EventRow[] = [];
				for (const m of remaining) {
					const out = await undoMember(
						ctx,
						actor,
						sp,
						m,
						applied,
						groupIds,
						access,
					);
					if (!out.ok) {
						next.push(m);
						last = out;
					}
				}
				if (next.length === remaining.length) throw new GroupFailed(last);
				remaining = next;
			}
		});
	} catch (e) {
		if (e instanceof GroupFailed) return { members, outcome: e.outcome };
		throw e;
	}
	for (const id of applied.touched) touched.add(id);
	for (const c of applied.comments)
		announce(tx, commentsEvent(c.task, c.project, actor, ctx));
	for (const d of applied.deleted) {
		announce(tx, taskEvent("deleted", d.task, d.project, actor, ctx));
		await announceTaskIds(tx, ctx, actor, [d.task.parentId], "updated");
	}
	return { members, outcome: ok };
}

/**
 * Changes undo can reverse: those made with a token (an agent's), GitHub's
 * moves (the system actor named "GitHub") and the changes of a system run
 * (a system actor with a `runId`), which only a workspace admin with a
 * browser session may undo (`authorize`). Other web changes are not
 * undoable: the web is not an agent surface.
 */
function undoableOrigin(row: EventRow): boolean {
	return (
		row.tokenId !== null ||
		(row.via === "system" &&
			(row.clientName === "GitHub" || row.agentSessionId !== null))
	);
}

async function announceTouched(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	touched: Set<string>,
) {
	if (touched.size === 0) return;
	const ids = [...touched];
	if (ids.length <= BULK_TASK_EVENT_LIMIT) {
		await announceTaskIds(tx, ctx, actor, ids, "updated");
		return;
	}
	// Many tasks: one event per project, as every bulk operation does.
	const byProject = new Map<string, typeof projects.$inferSelect>();
	for (let i = 0; i < ids.length; i += 500) {
		const rows = await tx
			.select({ project: projects })
			.from(tasks)
			.innerJoin(projects, eq(projects.id, tasks.projectId))
			.where(inArray(tasks.id, ids.slice(i, i + 500)));
		for (const r of rows) byProject.set(r.project.id, r.project);
	}
	for (const project of byProject.values())
		announce(tx, projectEvent("updated", project, actor, ctx));
}

/**
 * Undoes one history event (with the rest of its call, see `undoGroup`).
 * Restores exactly the previous value only while the current value is still
 * the one the event left and no later standing change touched the same thing
 * (`changed_since` otherwise, see `changedLater`), once per event, and
 * writes its own history and live events. Whoever cannot read the task gets
 * `not_found`; anyone not allowed to undo it, `{ undone: false, reason:
 * "forbidden" }`. Only changes made with a token can be undone.
 */
export async function undoEvent(
	ctx: Ctx,
	actor: Actor,
	eventId: string,
): Promise<{ undone: boolean; reason?: UndoReason }> {
	return runTx(ctx, async (tx) => {
		const [row] = await tx
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.id, eventId))
			.limit(1);
		if (!row) throw eventNotFound();
		const touched = new Set<string>();
		const { outcome } = await undoGroup(
			ctx,
			actor,
			tx,
			row,
			touched,
			createTaskAccess(ctx, actor, tx),
		);
		if (!outcome.ok) return { undone: false, reason: outcome.reason };
		await announceTouched(ctx, actor, tx, touched);
		return { undone: true };
	});
}

/**
 * Undoes the changes of an agent session, newest to oldest, in one
 * transaction. Scope: the events of that session in the workspace of its
 * oldest event, by the person or agent who made it (and, for a token, only
 * those made with that same token). Allowed to that owner and to a workspace
 * admin; anyone else, or an unknown session, gets `not_found`. Events on
 * tasks the actor cannot see are neither undone nor mentioned. With
 * `inWorkspaceId` (the workspace a route names) a session whose events are in
 * another workspace is `not_found`. At most
 * `UNDO_SESSION_MAX` events; a longer run is undone event by event.
 */
export async function undoSession(
	ctx: Ctx,
	actor: Actor,
	agentSessionId: string,
	inWorkspaceId?: string,
): Promise<{
	undone: number;
	skipped: { eventId: string; reason: UndoReason }[];
}> {
	if (actor.kind !== "user")
		throw new PulsoError(
			"forbidden",
			"Solo una persona o un agente puede deshacer",
		);
	return runTx(ctx, async (tx) => {
		const own: SQL[] = [
			eq(taskEvents.agentSessionId, agentSessionId),
			notLike(taskEvents.data, UNDO_MARK),
			...(actor.token ? [eq(taskEvents.tokenId, actor.token.id)] : []),
		];
		const [oldest] = await tx
			.select({ event: taskEvents, workspaceId: projects.workspaceId })
			.from(taskEvents)
			.innerJoin(tasks, eq(tasks.id, taskEvents.taskId))
			.innerJoin(projects, eq(projects.id, tasks.projectId))
			.where(and(...own))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
			.limit(1);
		if (!oldest) throw eventNotFound();
		if (inWorkspaceId !== undefined && oldest.workspaceId !== inWorkspaceId)
			throw eventNotFound();
		const owner = oldest.event.actorId;
		const workspaceId = oldest.workspaceId;
		const isOwner = owner === actor.userId;
		const admin =
			!isOwner &&
			!actor.token &&
			(await can(
				ctx,
				actor,
				"workspace.manage",
				{ type: "workspace", workspaceId },
				tx,
			));
		if (!isOwner && !admin) throw eventNotFound();
		const rows = await tx
			.select({ event: taskEvents })
			.from(taskEvents)
			.innerJoin(tasks, eq(tasks.id, taskEvents.taskId))
			.innerJoin(projects, eq(projects.id, tasks.projectId))
			.where(
				undoableSessionEvents({
					sessionIds: [agentSessionId],
					workspaceId,
					tokenId: actor.token?.id,
					ownerId: owner,
				}),
			)
			.orderBy(desc(taskEvents.createdAt), desc(taskEvents.id))
			.limit(UNDO_SESSION_MAX + 1);
		if (rows.length > UNDO_SESSION_MAX)
			throw new PulsoError(
				"validation",
				`La sesión tiene más de ${UNDO_SESSION_MAX} cambios; deshaz por evento (eventId)`,
				{ field: "sessionId", max: UNDO_SESSION_MAX },
			);
		const touched = new Set<string>();
		const handled = new Set<string>();
		const access = createTaskAccess(ctx, actor, tx);
		const skipped: { eventId: string; reason: UndoReason }[] = [];
		let undone = 0;
		for (const { event: e } of rows) {
			if (handled.has(e.id)) continue;
			handled.add(e.id);
			let result: { members: EventRow[]; outcome: Outcome };
			try {
				result = await undoGroup(ctx, actor, tx, e, touched, access);
			} catch (err) {
				// A task the actor cannot see: nothing is done and nothing is said about it.
				if (err instanceof PulsoError && err.code === "not_found") continue;
				throw err;
			}
			for (const m of result.members) handled.add(m.id);
			if (result.outcome.ok) undone += result.members.length;
			else
				for (const m of result.members)
					skipped.push({ eventId: m.id, reason: result.outcome.reason });
		}
		await announceTouched(ctx, actor, tx, touched);
		return { undone, skipped };
	});
}

const exactlyOne = () =>
	new PulsoError(
		"validation",
		"Indica eventId o sessionId, solo uno de los dos",
		{ field: "eventId", fields: ["eventId", "sessionId"] },
	);

/** The `undo` entry point of REST and MCP: exactly one of `eventId` and `sessionId`. */
export async function undo(
	ctx: Ctx,
	actor: Actor,
	input: UndoInput,
): Promise<
	| { undone: boolean; reason?: UndoReason }
	| { undone: number; skipped: { eventId: string; reason: UndoReason }[] }
> {
	const data = parseInput(UndoInput, input);
	if ((data.eventId === undefined) === (data.sessionId === undefined))
		throw exactlyOne();
	if (data.eventId !== undefined) return undoEvent(ctx, actor, data.eventId);
	return undoSession(ctx, actor, data.sessionId ?? "");
}

// The names the equivalence battery (undoBattery.ts, undo.equivalence.test.ts) uses.
export { undoEvent as legacyUndoEvent, undoSession as legacyUndoSession };
