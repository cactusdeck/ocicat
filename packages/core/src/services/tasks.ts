import {
	type CreateTaskInput,
	CreateTaskInput as CreateTaskInputSchema,
	MAX_ASSIGNEES,
	MAX_LABELS,
	type MoveTaskInput,
	MoveTaskInput as MoveTaskInputSchema,
	normalizeSearch,
	PulsoError,
	type StatusCategory,
	type TaskDetailDTO,
	type TaskSummaryDTO,
	type UpdateTaskInput,
	UpdateTaskInput as UpdateTaskInputSchema,
} from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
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
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { can } from "../policy";
import {
	actorVia,
	type EventInput,
	eventOrigin,
	labelRemovedEvent,
	recordEvents,
	statusEvent,
} from "./events";
import { notifyAssigned, notifyStatusChange } from "./notifications";
import { loadProjectFor, type ProjectRow, projectResource } from "./projects";
import { announce, announceTaskIds, taskEvent } from "./realtime";
import { completedAtFor } from "./statuses";
import { rankAfter, rankAtEnd } from "./taskRank";
import {
	loadTaskFor,
	type TaskRow,
	toTaskDetail,
	toTaskSummaries,
} from "./taskReads";
import { parseInput } from "./validate";

type StatusRow = typeof statuses.$inferSelect;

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

function invalidStatus(list: StatusRow[]): PulsoError {
	return new PulsoError(
		"validation",
		"Ese estado no pertenece a este proyecto",
		{
			field: "statusId",
			valid: list.map((s) => ({ id: s.id, name: s.name })),
		},
	);
}

/** Ids among `userIds` who may NOT be assigned: whoever cannot write in the project. */
async function unassignable(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	userIds: string[],
): Promise<string[]> {
	const bad: string[] = [];
	for (const userId of userIds) {
		const ok = await can(
			ctx,
			{ kind: "user", userId, via: "web" },
			"project.write",
			projectResource(project),
			db,
		);
		if (!ok) bad.push(userId);
	}
	return bad;
}

export async function assertAssignable(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	userIds: string[],
	field = "assigneeIds",
) {
	const invalid = await unassignable(ctx, db, project, userIds);
	if (invalid.length > 0)
		throw new PulsoError(
			"validation",
			"Alguna de las personas no puede recibir tareas de este proyecto",
			{ field, invalid },
		);
}

export async function assertLabelsInWorkspace(
	db: DbOrTx,
	workspaceId: string,
	labelIds: string[],
	field = "labelIds",
) {
	if (labelIds.length === 0) return;
	const found = await db
		.select({ id: labels.id })
		.from(labels)
		.where(
			and(eq(labels.workspaceId, workspaceId), inArray(labels.id, labelIds)),
		);
	if (found.length !== labelIds.length)
		throw new PulsoError(
			"validation",
			"Alguna de las etiquetas no existe en este espacio",
			{ field },
		);
}

export async function createTask(
	ctx: Ctx,
	actor: Actor,
	input: Partial<CreateTaskInput> &
		Pick<CreateTaskInput, "projectId" | "title">,
): Promise<TaskDetailDTO> {
	const data = parseInput(CreateTaskInputSchema, input);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			data.projectId,
			"project.write",
			tx,
		);
		const list = await projectStatuses(tx, project.id);
		const status =
			data.statusId === undefined
				? list.find((s) => s.category === "unstarted")
				: list.find((s) => s.id === data.statusId);
		if (!status) throw invalidStatus(list);
		const assigneeIds = [...new Set(data.assigneeIds)];
		const labelIds = [...new Set(data.labelIds)];
		await assertAssignable(ctx, tx, project, assigneeIds);
		await assertLabelsInWorkspace(tx, project.workspaceId, labelIds);
		if (data.parentId) {
			const [parent] = await tx
				.select({ projectId: tasks.projectId, deletedAt: tasks.deletedAt })
				.from(tasks)
				.where(eq(tasks.id, data.parentId))
				.limit(1);
			if (!parent || parent.projectId !== project.id || parent.deletedAt)
				throw new PulsoError(
					"validation",
					"La tarea padre debe existir en este mismo proyecto",
					{ field: "parentId" },
				);
		}
		// Numbering is read-then-write on purpose: `runTx` serializes every writer
		// of a database and Pulso runs one process per database, so nobody can
		// take `next_number` between the read in `loadProjectFor` and the update
		// below. A database shared by several processes must switch to an atomic
		// increment (`update ... returning`) before it is supported.
		const now = ctx.now();
		const row = {
			id: ctx.newId(),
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
				throw new PulsoError(
					"conflict",
					"Prueba de nuevo: otra persona creó una tarea a la vez",
				);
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
		await recordEvents(ctx, tx, actor, row.id, [{ kind: "created", data: {} }]);
		await notifyAssigned(ctx, tx, actor, row, project, assigneeIds);
		announce(tx, taskEvent("created", row, project, actor, ctx));
		await announceTaskIds(tx, ctx, actor, [row.parentId], "updated");
		return toTaskDetail(ctx, actor, tx, row as TaskRow, project);
	});
}

/** Edits of the same description by the same person merge for this long after the first one. */
const DESCRIPTION_MERGE_WINDOW_MS = 10 * 60_000;

const CYCLE_MESSAGE =
	"Una tarea no puede ser sub-tarea de sí misma ni de sus sub-tareas";

async function assertValidParent(db: DbOrTx, task: TaskRow, parentId: string) {
	const invalid = (message: string) =>
		new PulsoError("validation", message, { field: "parentId" });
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
		throw invalid("La tarea padre debe existir en este mismo proyecto");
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
	if (
		prev &&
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

export async function updateTask(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	input: UpdateTaskInput,
): Promise<TaskDetailDTO> {
	const data = parseInput(UpdateTaskInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.write",
			tx,
		);
		const now = ctx.now();
		const changes: Partial<typeof tasks.$inferInsert> = {};
		const events: EventInput[] = [];
		let descriptionEdit: { from: string; to: string } | null = null;
		let enteredCategory: string | null = null;

		if (data.title !== undefined && data.title !== task.title) {
			changes.title = data.title;
			changes.searchText = normalizeSearch(data.title);
			events.push({
				kind: "title",
				data: { from: task.title, to: data.title },
			});
		}
		if (
			data.description !== undefined &&
			data.description !== task.description
		) {
			changes.description = data.description;
			descriptionEdit = { from: task.description, to: data.description };
		}
		if (data.statusId !== undefined && data.statusId !== task.statusId) {
			const list = await projectStatuses(tx, project.id);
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
				statusEvent({ id: task.statusId, name: prev?.name ?? "" }, next),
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
				throw new PulsoError(
					"validation",
					"La fecha límite no puede ser anterior a la de inicio",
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
			throw new PulsoError(
				"validation",
				`Una tarea admite como máximo ${MAX_ASSIGNEES} asignados`,
				{ field: "assigneeIds", limit: MAX_ASSIGNEES },
			);
		await assertAssignable(ctx, tx, project, addedUsers);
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
				throw new PulsoError(
					"validation",
					"El responsable principal debe estar entre los asignados",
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
			throw new PulsoError(
				"validation",
				`Una tarea admite como máximo ${MAX_LABELS} etiquetas`,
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

		const columnsChanged = Object.keys(changes).length > 0;
		if (!columnsChanged && events.length === 0)
			return toTaskDetail(ctx, actor, tx, task, project);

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
		await notifyAssigned(ctx, tx, actor, task, project, addedUsers);
		if (enteredCategory !== null)
			await notifyStatusChange(
				ctx,
				tx,
				actor,
				updated,
				project,
				enteredCategory,
				addedUsers,
			);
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
		}
		if (events.length > 0) await recordEvents(ctx, tx, actor, task.id, events);
		announce(tx, taskEvent("updated", task, project, actor, ctx));
		if (changes.parentId !== undefined)
			await announceTaskIds(
				tx,
				ctx,
				actor,
				[task.parentId, changes.parentId],
				"updated",
			);
		return toTaskDetail(ctx, actor, tx, updated, project);
	});
}

export async function moveTask(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	input: MoveTaskInput,
): Promise<TaskSummaryDTO> {
	const data = parseInput(MoveTaskInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.write",
			tx,
		);
		const summary = async (row: TaskRow) => {
			const [one] = await toTaskSummaries(tx, [row], project);
			if (!one) throw new PulsoError("not_found", "No encontramos esa tarea");
			return one;
		};
		const targetId = data.statusId ?? task.statusId;
		const list = await projectStatuses(tx, project.id);
		const target = list.find((s) => s.id === targetId);
		if (!target) throw invalidStatus(list);
		if (data.afterTaskId === task.id) return summary(task);
		// No position asked: only the status changes and the task keeps its place in the order.
		const statusOnly = data.afterTaskId === undefined && !data.atEnd;
		if (statusOnly && target.id === task.statusId) return summary(task);
		if (data.atEnd && target.id === task.statusId) {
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
		} else if (target.id === task.statusId && !data.atEnd) {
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
			if ((before?.id ?? null) === (data.afterTaskId ?? null))
				return summary(task);
		}
		const rank = statusOnly
			? task.rank
			: data.atEnd
				? await rankAtEnd(tx, project.id)
				: await rankAfter(
						tx,
						project.id,
						target.id,
						data.afterTaskId ?? null,
						task.id,
					);
		const statusChanged = target.id !== task.statusId;
		const now = ctx.now();
		const changes: Partial<typeof tasks.$inferInsert> = { rank };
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
				throw new PulsoError(
					"conflict",
					"Prueba de nuevo: otra persona movió tareas a la vez",
				);
			throw e;
		}
		if (statusChanged)
			await recordEvents(ctx, tx, actor, task.id, [
				statusEvent(
					{
						id: task.statusId,
						name: list.find((s) => s.id === task.statusId)?.name ?? "",
					},
					target,
				),
			]);
		if (statusChanged)
			await notifyStatusChange(ctx, tx, actor, task, project, target.category);
		announce(tx, taskEvent("moved", task, project, actor, ctx));
		return summary({ ...task, ...changes } as TaskRow);
	});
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
		const now = ctx.now();
		await tx
			.update(tasks)
			.set({ deletedAt: now, updatedAt: now })
			.where(eq(tasks.id, task.id));
		await recordEvents(ctx, tx, actor, task.id, [
			{ kind: "deleted", data: {} },
		]);
		announce(tx, taskEvent("deleted", task, project, actor, ctx));
		await announceTaskIds(tx, ctx, actor, [task.parentId], "updated");
	});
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
