import {
	addDays,
	CalendarDate,
	type CycleSummary,
	closedEndDate,
	nextCycleStart,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq, inArray, isNull, lt, max } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { cycles, projects, statuses, tasks } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import type { CycleRow } from "./cycleAccess";
import { recordTaskEvents } from "./events";
import { progressOf } from "./progress";
import type { ProjectRow } from "./projects";
import { announce, projectEvent } from "./realtime";
import { parseInput } from "./validate";

// The roll-over lives apart from `cycles.ts` (which closes a cycle by hand with
// the same `closeAndCarry`): services must not import each other in circles.

const SYSTEM: Actor = { kind: "system" };

/** Overdue cycles one pass closes per project; the rest wait for the next pass. */
const MAX_CYCLES_PER_PROJECT = 500;

export type RollOverResult = {
	closed: number;
	carried: number;
	created: number;
};

/**
 * Closes `cycle` inside `tx`: stores its summary, moves its open tasks (not
 * started or started) to the project's next open cycle, or to none when there
 * is no next one and cycles are off, and creates that next cycle (the day after
 * the project's last cycle ends but never before `today`, `cycleWeeks` long) when cycles are on. Done and canceled tasks
 * stay. Each moved task gets a `cycle` event with `carried: true`. The caller
 * has checked the permission and that the cycle is not closed yet.
 *
 * A cycle closed before its planned end keeps its real dates: it ends the day
 * before `today` (or on its first day; see `closedEndDate`), so the next cycle
 * can start today instead of waiting for the planned end.
 */
export async function closeAndCarry(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	project: ProjectRow,
	cycle: CycleRow,
	today: string,
): Promise<{ closedRow: CycleRow; carried: number; created: boolean }> {
	const now = ctx.now();
	const progress = await progressOf(tx, eq(tasks.cycleId, cycle.id));
	const open = await tx
		.select({ id: statuses.id })
		.from(statuses)
		.where(
			and(
				eq(statuses.projectId, project.id),
				inArray(statuses.category, ["unstarted", "started"]),
			),
		);
	const openStatusIds = open.map((s) => s.id);
	const movable = and(
		eq(tasks.cycleId, cycle.id),
		isNull(tasks.deletedAt),
		inArray(tasks.statusId, openStatusIds),
	);
	const carriedTasks =
		openStatusIds.length === 0
			? []
			: await tx.select({ id: tasks.id }).from(tasks).where(movable);

	// Closed early: the days it did not use are given back first, so the
	// project's last end below already counts the real one.
	const endDate = closedEndDate(cycle, today);
	if (endDate !== cycle.endDate)
		await tx.update(cycles).set({ endDate }).where(eq(cycles.id, cycle.id));

	// The next cycle starts after this one ends, so two never overlap.
	let next = await findNext(tx, project.id, endDate);
	let created = false;
	if (!next && project.cyclesEnabled) {
		const [{ latest, lastEnd } = { latest: null, lastEnd: null }] = await tx
			.select({ latest: max(cycles.number), lastEnd: max(cycles.endDate) })
			.from(cycles)
			.where(eq(cycles.projectId, project.id));
		// After every cycle of the project (a later closed one included), never in
		// the past: a gap left by a long outage stays a gap, no empty cycles.
		const startDate = nextCycleStart(lastEnd ?? endDate, today);
		const row = {
			id: ctx.newId(),
			projectId: project.id,
			number: (latest ?? 0) + 1,
			name: null,
			startDate,
			endDate: addDays(startDate, project.cycleWeeks * 7 - 1),
			closedAt: null,
			summary: null,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: now,
		} satisfies typeof cycles.$inferInsert;
		await tx.insert(cycles).values(row);
		next = row;
		created = true;
	}

	if (carriedTasks.length > 0) {
		await tx
			.update(tasks)
			.set({ cycleId: next?.id ?? null, updatedAt: now })
			.where(movable);
		await recordTaskEvents(
			ctx,
			tx,
			actor,
			carriedTasks.map((t) => ({
				taskId: t.id,
				events: [
					{
						kind: "cycle" as const,
						data: { from: cycle.id, to: next?.id ?? null, carried: true },
					},
				],
			})),
		);
	}

	const summary: CycleSummary = {
		done: progress.tasks.done,
		canceled: progress.tasks.canceled,
		carried: progress.tasks.unstarted + progress.tasks.started,
		points: {
			done: progress.points.done,
			total:
				progress.points.unstarted +
				progress.points.started +
				progress.points.done,
		},
	};
	const closedRow = {
		...cycle,
		endDate,
		closedAt: now,
		summary: JSON.stringify(summary),
	};
	await tx
		.update(cycles)
		.set({ closedAt: closedRow.closedAt, summary: closedRow.summary })
		.where(eq(cycles.id, cycle.id));
	announce(tx, projectEvent("cycles", project, actor, ctx));
	return { closedRow, carried: carriedTasks.length, created };
}

async function findNext(
	tx: Tx,
	projectId: string,
	afterDay: string,
): Promise<CycleRow | undefined> {
	const rows = await tx
		.select()
		.from(cycles)
		.where(and(eq(cycles.projectId, projectId), isNull(cycles.closedAt)))
		.orderBy(asc(cycles.startDate));
	return rows.find((c) => c.startDate > afterDay);
}

/**
 * The automatic hand-over, for the server's timer: every open cycle that ended
 * before `today` is closed, in order, and its open tasks move on (see
 * `closeAndCarry`). Acts as the system. A server that was off for weeks catches
 * up here: overdue cycles close one after another, the tasks end in the first
 * cycle that has not ended, and the one cycle created starts after every cycle
 * of the project and not before today, so it never overlaps (a gap stays a gap). Idempotent: a second pass
 * finds nothing. Archived projects are left alone.
 */
export async function rollOverCycles(
	ctx: Ctx,
	today: string,
): Promise<RollOverResult> {
	const day = parseInput(CalendarDate, today);
	const due = await ctx.db
		.selectDistinct({ projectId: cycles.projectId })
		.from(cycles)
		.where(and(isNull(cycles.closedAt), lt(cycles.endDate, day)));
	const result: RollOverResult = { closed: 0, carried: 0, created: 0 };
	for (const { projectId } of due) {
		const r = await runTx(ctx, async (tx) => {
			const sub: RollOverResult = { closed: 0, carried: 0, created: 0 };
			const [project] = await tx
				.select()
				.from(projects)
				.where(eq(projects.id, projectId))
				.limit(1);
			if (!project || project.archivedAt !== null) return sub;
			for (let i = 0; i < MAX_CYCLES_PER_PROJECT; i++) {
				// Re-read inside the transaction: another pass may have closed it.
				const [cycle] = await tx
					.select()
					.from(cycles)
					.where(
						and(
							eq(cycles.projectId, projectId),
							isNull(cycles.closedAt),
							lt(cycles.endDate, day),
						),
					)
					.orderBy(asc(cycles.startDate))
					.limit(1);
				if (!cycle) break;
				const done = await closeAndCarry(ctx, tx, SYSTEM, project, cycle, day);
				sub.closed += 1;
				sub.carried += done.carried;
				if (done.created) sub.created += 1;
			}
			return sub;
		});
		result.closed += r.closed;
		result.carried += r.carried;
		result.created += r.created;
	}
	return result;
}
