import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { eq, inArray } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { projects, tasks } from "../db/schema";
import { queueLiveEvent } from "../db/tx";
import type { Tx } from "../db/types";
import type { ProjectRow } from "./projects";
import type { TaskRow } from "./taskReads";

export const actorIdOf = (actor: Actor): string | null =>
	actor.kind === "user" ? actor.userId : null;

/**
 * Notes `event` to go out once `tx` commits (never before, never if it rolls
 * back). With `to`, only that person's connections receive it. Events carry
 * ids, reference, type, author and instant, never content.
 */
export function announce(tx: Tx, event: LiveEvent, to?: string): void {
	queueLiveEvent(tx, to === undefined ? { event } : { event, to });
}

export const taskRef = (
	task: Pick<TaskRow, "number">,
	project: Pick<ProjectRow, "key">,
): string => `${project.key}-${task.number}`;

type TaskOp = Extract<LiveEvent, { type: "task" }>["op"];
type ProjectOp = Extract<LiveEvent, { type: "project" }>["op"];

export function taskEvent(
	op: TaskOp,
	task: Pick<TaskRow, "id" | "number">,
	project: Pick<ProjectRow, "id" | "workspaceId" | "key">,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "task",
		op,
		workspaceId: project.workspaceId,
		projectId: project.id,
		taskId: task.id,
		ref: taskRef(task, project),
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

export function projectEvent(
	op: ProjectOp,
	project: Pick<ProjectRow, "id" | "workspaceId">,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "project",
		op,
		workspaceId: project.workspaceId,
		projectId: project.id,
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

export function commentsEvent(
	task: Pick<TaskRow, "id" | "number">,
	project: Pick<ProjectRow, "id" | "workspaceId" | "key">,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "comments",
		workspaceId: project.workspaceId,
		projectId: project.id,
		taskId: task.id,
		ref: taskRef(task, project),
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

export function groupEvent(
	type: "labels" | "views" | "members",
	workspaceId: string,
	projectId: string | null,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type,
		workspaceId,
		projectId,
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

/** Above this many touched tasks, announce one project-level event instead of one per task. */
export const BULK_TASK_EVENT_LIMIT = 20;

/**
 * One `task` event per touched task, or, past the limit, a single project
 * event with `bulkOp` (`statuses`/`updated`) so the hub and clients are not flooded.
 */
export function announceTasks(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	project: Pick<ProjectRow, "id" | "workspaceId" | "key">,
	op: TaskOp,
	touched: Pick<TaskRow, "id" | "number">[],
	bulkOp: ProjectOp,
): void {
	if (touched.length === 0) return;
	if (touched.length > BULK_TASK_EVENT_LIMIT) {
		announce(tx, projectEvent(bulkOp, project, actor, ctx));
		return;
	}
	for (const task of touched)
		announce(tx, taskEvent(op, task, project, actor, ctx));
}

/**
 * Announces `op` for live tasks by id, in the order given, each with its own
 * project (the tasks may belong to different ones). Deleted or unknown ids are skipped.
 */
export async function announceTaskIds(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	taskIds: (string | null | undefined)[],
	op: TaskOp,
): Promise<void> {
	const ids = [
		...new Set(taskIds.filter((id): id is string => typeof id === "string")),
	];
	if (ids.length === 0) return;
	const rows = await tx
		.select({ task: tasks, project: projects })
		.from(tasks)
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(inArray(tasks.id, ids));
	const byId = new Map(rows.map((r) => [r.task.id, r]));
	for (const id of ids) {
		const row = byId.get(id);
		if (row && row.task.deletedAt === null)
			announce(tx, taskEvent(op, row.task, row.project, actor, ctx));
	}
}
