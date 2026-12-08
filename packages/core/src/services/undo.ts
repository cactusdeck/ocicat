import {
	PulsoError,
	UNDO_SESSION_MAX,
	UNDOABLE_EVENT_KINDS,
	UndoInput,
} from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, notLike, type SQL } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { inJsonList } from "../db/dialect";
import { projects, taskEvents, tasks } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { can } from "../policy";
import {
	announce,
	announceTaskIds,
	BULK_TASK_EVENT_LIMIT,
	projectEvent,
} from "./realtime";
import { UNDO_MARK, undoableSessionEvents } from "./sessionUndoScope";
import { createTaskAccess, taskNotFound } from "./taskReads";
import { applyUndo } from "./undoApply";
import { decideUndo, type UndoReason } from "./undoPlan";
import { type EventRow, loadUndoSnapshot } from "./undoSnapshot";
import { parseInput } from "./validate";

export type { UndoReason };

/**
 * The closed list of history events an undo may reverse. Everything else
 * (attachments, deleted, restored, the events an undo itself writes) is
 * `not_undoable`. How "the value is still the one the event left" is decided
 * for each kind is in the handlers of `undoPlan.ts`.
 */
export const UNDOABLE_KINDS = UNDOABLE_EVENT_KINDS;

const eventNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese cambio",
		en: "We could not find that change",
	});

/** Most events one session undo touches; a longer run is undone event by event. */
export { UNDO_SESSION_MAX };

/** The undo's own clock: every instant it writes is the one it read first. */
const atOnce = (ctx: Ctx): Ctx => {
	const at = ctx.now();
	return { ...ctx, now: () => at };
};

/**
 * Live events for the tasks the undo touched, after the rest: one `task`
 * event each while they are few, one per project past that (as every bulk
 * operation does).
 */
async function announceTouched(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	touched: string[],
) {
	if (touched.length === 0) return;
	if (touched.length <= BULK_TASK_EVENT_LIMIT) {
		await announceTaskIds(tx, ctx, actor, touched, "updated");
		return;
	}
	const rows = await tx
		.selectDistinct({ project: projects })
		.from(tasks)
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(inJsonList(tx, tasks.id, touched));
	for (const { project } of rows)
		announce(tx, projectEvent("updated", project, actor, ctx));
}

/**
 * Undoes `rows` (newest first) in `tx`: reads what it needs table by table
 * (`loadUndoSnapshot`), decides in memory with the rules of each kind
 * (`decideUndo`) and writes by sets (`applyUndo`), then announces.
 */
async function undoRows(ctx: Ctx, actor: Actor, tx: Tx, rows: EventRow[]) {
	const snapshot = await loadUndoSnapshot(
		ctx,
		actor,
		tx,
		rows,
		createTaskAccess(ctx, actor, tx),
	);
	const decision = decideUndo(ctx, actor, snapshot, rows);
	await applyUndo(ctx, actor, tx, decision);
	return decision;
}

/**
 * Undoes one history event, with the rest of its call that depends on it
 * (`FAMILIES` in undoPlan.ts): one group, by the same engine as a session.
 * Restores exactly the previous value only while the current value is still
 * the one the event left and no later standing change touched the same thing
 * (`changed_since` otherwise), once per event, and writes its own history and
 * live events. Whoever cannot read the task gets `not_found`; anyone not
 * allowed to undo it, `{ undone: false, reason: "forbidden" }`. Only changes
 * made with a token, GitHub's moves and the changes of a system run can be
 * undone (`undoableOrigin` in undoPlan.ts).
 */
export async function undoEvent(
	ctx: Ctx,
	actor: Actor,
	eventId: string,
): Promise<{ undone: boolean; reason?: UndoReason }> {
	return runTx(ctx, async (tx) => {
		const at = atOnce(ctx);
		const [row] = await tx
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.id, eventId))
			.limit(1);
		if (!row) throw eventNotFound();
		const decision = await undoRows(at, actor, tx, [row]);
		const [result] = decision.results;
		if (!result || result.hidden) throw taskNotFound();
		if (!result.outcome.ok)
			return { undone: false, reason: result.outcome.reason };
		await announceTouched(at, actor, tx, decision.live.touched);
		return { undone: true };
	});
}

/**
 * Undoes the changes of an agent session, newest to oldest, in one
 * transaction. Scope: the events of that session in the workspace of its
 * oldest event, by the person or agent who made it (and, for a token, only
 * those made with that same token). Allowed to that owner and to a workspace
 * admin; anyone else, or an unknown session, gets `not_found`. The id of a
 * system run (`Actor.runId`) is such a session too, with no person as its
 * owner: only a workspace admin with a browser session may undo it (a token
 * never: its own token is not there, so it is `not_found`). Events on
 * tasks the actor cannot see are neither undone nor mentioned. With
 * `inWorkspaceId` (the workspace a route names) a session whose events are in
 * another workspace is `not_found`. At most `UNDO_SESSION_MAX` events; a
 * longer run is undone event by event.
 *
 * It reads table by table, decides in memory and writes by sets (undoPlan.ts,
 * undoApply.ts): the statements do not grow with the events (48 for 150 or
 * for 300 events of every kind on two projects, `undo.statements.test.ts`).
 * They grow only with what the events name: the access checks of each
 * project (`project.read`, `project.write`, and those of the other side of a
 * relation), the check of each person who may come back as an assignee, in
 * each project (`unassignable`), one insert per task whose agent gets woken
 * again, and one history insert per 500 rows. Every instant it writes is one
 * (`ctx.now()` read once), and extension listeners hear the whole undo in one
 * call.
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
		throw new PulsoError("forbidden", {
			es: "Solo una persona o un agente puede deshacer",
			en: "Only a person or an agent can undo",
		});
	return runTx(ctx, async (tx) => {
		const at = atOnce(ctx);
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
				at,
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
				{
					es: `La sesión tiene más de ${UNDO_SESSION_MAX} cambios; deshaz por evento (eventId)`,
					en: `The session has more than ${UNDO_SESSION_MAX} changes; undo by event (eventId)`,
				},
				{ field: "sessionId", max: UNDO_SESSION_MAX },
			);
		const decision = await undoRows(
			at,
			actor,
			tx,
			rows.map((r) => r.event),
		);
		const skipped: { eventId: string; reason: UndoReason }[] = [];
		let undone = 0;
		// A task the actor cannot see: nothing is done and nothing is said about it.
		for (const result of decision.results) {
			if (result.hidden) continue;
			const { members, outcome } = result;
			if (outcome.ok) undone += members.length;
			else
				for (const m of members)
					skipped.push({ eventId: m.id, reason: outcome.reason });
		}
		await announceTouched(at, actor, tx, decision.live.touched);
		return { undone, skipped };
	});
}

const exactlyOne = () =>
	new PulsoError(
		"validation",
		{
			es: "Indica eventId o sessionId, solo uno de los dos",
			en: "Give eventId or sessionId, only one of the two",
		},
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
