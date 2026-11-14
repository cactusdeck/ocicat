import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { eq, inArray } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	memberships,
	projects,
	projectTeams,
	tasks,
	workspaces,
} from "../db/schema";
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

/**
 * Above this many touched tasks an operation announces only its project-level
 * (or workspace-level) event, never one `task` event per task.
 */
export const BULK_TASK_EVENT_LIMIT = 20;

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

/**
 * For operations that touch many tasks: one `task` event per task while there
 * are at most `BULK_TASK_EVENT_LIMIT`; past that, none (the caller has already
 * announced the one project- or workspace-level event that covers them).
 */
export async function announceFewTasks(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	taskIds: string[],
	op: TaskOp,
): Promise<void> {
	if (taskIds.length > BULK_TASK_EVENT_LIMIT) return;
	await announceTaskIds(tx, ctx, actor, taskIds, op);
}

/**
 * A change in who is in a workspace or what role they have. Everyone in the
 * workspace gets a `members` event; the affected person also gets a targeted
 * one so the hub revalidates only them (access, role, removal).
 */
export function announceMember(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	workspaceId: string,
	userId: string | null,
): void {
	const event = groupEvent("members", workspaceId, null, actor, ctx);
	announce(tx, event);
	if (userId !== null) announce(tx, event, userId);
}

/**
 * Tells only `userId`, once per workspace in `workspaceIds`, that their access
 * changed (disabled, instance admin): the hub revalidates just that person.
 */
export function announceAccessOf(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	workspaceIds: string[],
	userId: string,
): void {
	for (const workspaceId of workspaceIds)
		announce(tx, groupEvent("members", workspaceId, null, actor, ctx), userId);
}

export async function workspaceIdsOfUser(
	tx: Tx,
	userId: string,
): Promise<string[]> {
	const rows = await tx
		.select({ id: memberships.workspaceId })
		.from(memberships)
		.where(eq(memberships.userId, userId));
	return rows.map((r) => r.id);
}

export async function allWorkspaceIds(tx: Tx): Promise<string[]> {
	const rows = await tx.select({ id: workspaces.id }).from(workspaces);
	return rows.map((r) => r.id);
}

/** `project access` for every project that grants access to one of these teams. */
export async function announceTeamProjects(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	teamIds: string[],
): Promise<void> {
	if (teamIds.length === 0) return;
	const rows = await tx
		.selectDistinct({ id: projects.id, workspaceId: projects.workspaceId })
		.from(projectTeams)
		.innerJoin(projects, eq(projects.id, projectTeams.projectId))
		.where(inArray(projectTeams.teamId, teamIds))
		.orderBy(projects.id);
	for (const project of rows)
		announce(tx, projectEvent("access", project, actor, ctx));
}
