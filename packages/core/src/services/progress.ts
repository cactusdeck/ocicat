import {
	PROGRESS_CATEGORIES,
	type ProgressDTO,
	type StatusCategory,
} from "@cactusdeck/pulso-shared";
import { and, count, eq, isNull, type SQL } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { statuses, tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { loadCycleFor } from "./cycleAccess";

type Tally = ProgressDTO["tasks"];

const empty = (): Tally => ({ unstarted: 0, started: 0, done: 0, canceled: 0 });

/**
 * Progress of the live tasks that match `where` (the caller already decided
 * which tasks the person may read): tasks and points per status category and
 * the whole percentage `done / (total - canceled)`. Grouped by category and
 * estimate, so the result stays small however many tasks there are.
 */
export async function progressOf(
	db: DbOrTx,
	where: SQL | undefined,
): Promise<ProgressDTO> {
	const rows = await db
		.select({
			category: statuses.category,
			estimate: tasks.estimate,
			n: count(),
		})
		.from(tasks)
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(and(isNull(tasks.deletedAt), where))
		.groupBy(statuses.category, tasks.estimate);
	const taskCount = empty();
	const points = empty();
	for (const r of rows) {
		const category = r.category as StatusCategory;
		if (!PROGRESS_CATEGORIES.includes(category)) continue;
		taskCount[category] += r.n;
		points[category] += (r.estimate ?? 0) * r.n;
	}
	const counted = taskCount.unstarted + taskCount.started + taskCount.done;
	return {
		tasks: taskCount,
		points,
		percent: counted === 0 ? 0 : Math.round((100 * taskCount.done) / counted),
	};
}

/** What progress is measured over: a cycle (milestones arrive with their own service). */
export type ProgressScope = { cycleId: string } | { milestoneId: string };

/**
 * Progress of a cycle (spec 6.7) over the tasks the person can read; inside a
 * project that is all or nothing, and someone who cannot read the project
 * gets `not_found`.
 */
export async function cycleProgress(
	ctx: Ctx,
	actor: Actor,
	scope: ProgressScope,
): Promise<ProgressDTO> {
	if (!("cycleId" in scope))
		throw new Error("Progress by milestone is not available yet");
	const { cycle } = await loadCycleFor(
		ctx,
		actor,
		scope.cycleId,
		"project.read",
	);
	return progressOf(
		ctx.db,
		and(eq(tasks.cycleId, cycle.id), eq(tasks.projectId, cycle.projectId)),
	);
}
