import {
	type AgentSessionDTO,
	UNDOABLE_EVENT_KINDS,
} from "@cactusdeck/pulso-shared";
import {
	and,
	count,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	max,
	min,
	notInArray,
	notLike,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { projects, taskEvents, tasks } from "../db/schema";
import { assertCan, can } from "../policy";
import { readableProjectIds } from "./projects";
import { resolveWorkspace } from "./workspaces";

/** Sessions a list shows at most (newest first). */
const SESSIONS_LIMIT = 100;
/** Marks the events an undo writes (`data.undoOf`): they are not changes of a session. */
const UNDO_MARK = '%"undoOf"%';

/**
 * The agent sessions that changed tasks of a workspace, newest first. A
 * session is whatever shares an `agent_session_id` on `task_events`, so the
 * list survives restarts. A person sees their own sessions, a workspace admin
 * everybody's. `changes` leaves out the events an undo wrote; `undoneAt` is
 * the instant of the last undo, once nothing of the session is left to undo.
 * Sessions that touched a project the actor cannot read are left out whole.
 */
export async function listAgentSessions(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<AgentSessionDTO[]> {
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	if (actor.kind !== "user") return [];
	const all =
		!actor.token &&
		(await can(ctx, actor, "workspace.manage", {
			type: "workspace",
			workspaceId: ws.id,
		}));
	const inScope = and(
		eq(projects.workspaceId, ws.id),
		isNotNull(taskEvents.agentSessionId),
		notLike(taskEvents.data, UNDO_MARK),
		...(all ? [] : [eq(taskEvents.actorId, actor.userId)]),
	);
	// A session that touched any project the actor cannot read (with this token, if
	// it is one) does not exist for them: no id, no count, no names.
	const readable = await readableProjectIds(ctx, actor, ws.id);
	// Nothing readable, nothing to list (an empty set must never mean "no filter").
	if (readable.length === 0) return [];
	const hidden = await ctx.db
		.selectDistinct({ id: taskEvents.agentSessionId })
		.from(taskEvents)
		.innerJoin(tasks, eq(tasks.id, taskEvents.taskId))
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(and(inScope, notInArray(projects.id, readable)));
	const hiddenIds = hidden.flatMap((h) => (h.id === null ? [] : [h.id]));
	const last = max(taskEvents.createdAt);
	const groups = await ctx.db
		.select({
			id: taskEvents.agentSessionId,
			userId: taskEvents.actorId,
			startedAt: min(taskEvents.createdAt),
			lastSeenAt: last,
			changes: count(),
			tokenId: max(taskEvents.tokenId),
			tokenName: max(taskEvents.tokenName),
			clientName: max(taskEvents.clientName),
		})
		.from(taskEvents)
		.innerJoin(tasks, eq(tasks.id, taskEvents.taskId))
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(
			and(
				inScope,
				...(hiddenIds.length > 0
					? [notInArray(taskEvents.agentSessionId, hiddenIds)]
					: []),
			),
		)
		.groupBy(taskEvents.agentSessionId, taskEvents.actorId)
		.orderBy(desc(last), desc(taskEvents.agentSessionId))
		.limit(SESSIONS_LIMIT);
	const ids = groups.flatMap((g) => (g.id === null ? [] : [g.id]));
	if (ids.length === 0) return [];

	// What is still to undo per session; a session with nothing left, and some changes, is undone.
	const pending = await ctx.db
		.select({ id: taskEvents.agentSessionId, n: count() })
		.from(taskEvents)
		.where(
			and(
				inArray(taskEvents.agentSessionId, ids),
				notLike(taskEvents.data, UNDO_MARK),
				inArray(taskEvents.kind, [...UNDOABLE_EVENT_KINDS]),
				isNull(taskEvents.undoneBy),
			),
		)
		.groupBy(taskEvents.agentSessionId);
	const pendingOf = new Map(pending.map((p) => [p.id, p.n]));
	const settled = ids.filter((id) => !pendingOf.has(id));
	const undoneAt = new Map<string, number>();
	if (settled.length > 0) {
		const undoers = await ctx.db
			.select({ id: taskEvents.agentSessionId, by: taskEvents.undoneBy })
			.from(taskEvents)
			.where(
				and(
					inArray(taskEvents.agentSessionId, settled),
					isNotNull(taskEvents.undoneBy),
				),
			);
		const byIds = [...new Set(undoers.flatMap((u) => (u.by ? [u.by] : [])))];
		const when =
			byIds.length === 0
				? []
				: await ctx.db
						.select({ id: taskEvents.id, at: taskEvents.createdAt })
						.from(taskEvents)
						.where(inArray(taskEvents.id, byIds));
		const atOf = new Map(when.map((w) => [w.id, w.at]));
		for (const u of undoers) {
			const at = u.by ? atOf.get(u.by) : undefined;
			if (u.id !== null && at !== undefined)
				undoneAt.set(u.id, Math.max(undoneAt.get(u.id) ?? 0, at));
		}
	}
	return groups.flatMap((g) =>
		g.id === null || g.userId === null
			? []
			: [
					{
						id: g.id,
						userId: g.userId,
						tokenId: g.tokenId,
						tokenName: g.tokenName,
						clientName: g.clientName,
						startedAt: g.startedAt ?? 0,
						lastSeenAt: g.lastSeenAt ?? 0,
						changes: g.changes,
						pending: pendingOf.get(g.id) ?? 0,
						undoneAt: pendingOf.has(g.id) ? null : (undoneAt.get(g.id) ?? null),
					},
				],
	);
}
