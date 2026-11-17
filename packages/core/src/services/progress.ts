import {
	PROGRESS_CATEGORIES,
	type ProgressDTO,
	type StatusCategory,
} from "@cactusdeck/pulso-shared";
import { and, count, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { statuses, tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { type CycleRow, loadCycleFor } from "./cycleAccess";
import { loadMilestoneFor } from "./milestoneAccess";
import { readableProjectIds } from "./projects";

type Tally = ProgressDTO["tasks"];

const empty = (): Tally => ({ unstarted: 0, started: 0, done: 0, canceled: 0 });

/** Folds rows of (category, estimate, count) into a `ProgressDTO`. */
function toProgress(
	rows: { category: string; estimate: number | null; n: number }[],
): ProgressDTO {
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
		// Rounded down: 199 of 200 is 99, and 100 means nothing is left open.
		percent: counted === 0 ? 0 : Math.floor((100 * taskCount.done) / counted),
	};
}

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
	return toProgress(rows);
}

/** Progress of a cycle the caller already loaded and may read. */
export const progressOfCycle = (
	db: DbOrTx,
	cycle: Pick<CycleRow, "id" | "projectId">,
): Promise<ProgressDTO> =>
	progressOf(
		db,
		and(eq(tasks.cycleId, cycle.id), eq(tasks.projectId, cycle.projectId)),
	);

/**
 * Progress of several milestones at once, over the tasks of `projectIds` (the
 * projects the person can read): one query however many milestones.
 */
export async function progressOfMilestones(
	db: DbOrTx,
	milestoneIds: string[],
	projectIds: string[],
): Promise<Map<string, ProgressDTO>> {
	const out = new Map<string, ProgressDTO>();
	if (milestoneIds.length === 0) return out;
	const rows = await db
		.select({
			milestoneId: tasks.milestoneId,
			category: statuses.category,
			estimate: tasks.estimate,
			n: count(),
		})
		.from(tasks)
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(
			and(
				isNull(tasks.deletedAt),
				inArray(tasks.milestoneId, milestoneIds),
				inArray(tasks.projectId, projectIds),
			),
		)
		.groupBy(tasks.milestoneId, statuses.category, tasks.estimate);
	const byMilestone = new Map<string, typeof rows>();
	for (const r of rows) {
		if (r.milestoneId === null) continue;
		byMilestone.set(r.milestoneId, [
			...(byMilestone.get(r.milestoneId) ?? []),
			r,
		]);
	}
	for (const id of milestoneIds)
		out.set(id, toProgress(byMilestone.get(id) ?? []));
	return out;
}

/**
 * Progress of several epics at once: the live tasks whose `epicId` is one of
 * `epicIds` (all in projects the caller can read), in one query.
 */
export async function progressOfEpics(
	db: DbOrTx,
	epicIds: string[],
): Promise<Map<string, ProgressDTO>> {
	const out = new Map<string, ProgressDTO>();
	if (epicIds.length === 0) return out;
	const rows = await db
		.select({
			epicId: tasks.epicId,
			category: statuses.category,
			estimate: tasks.estimate,
			n: count(),
		})
		.from(tasks)
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(and(isNull(tasks.deletedAt), inArray(tasks.epicId, epicIds)))
		.groupBy(tasks.epicId, statuses.category, tasks.estimate);
	const byEpic = new Map<string, typeof rows>();
	for (const r of rows) {
		if (r.epicId === null) continue;
		byEpic.set(r.epicId, [...(byEpic.get(r.epicId) ?? []), r]);
	}
	for (const id of epicIds) out.set(id, toProgress(byEpic.get(id) ?? []));
	return out;
}

/** What progress is measured over: a cycle or a milestone. */
export type ProgressScope = { cycleId: string } | { milestoneId: string };

/**
 * Progress of a cycle or a milestone (spec 6.7) over the tasks the person can
 * read. A cycle lives in one project, so it is all or nothing and someone who
 * cannot read the project gets `not_found`; a milestone spans the workspace
 * and counts only the tasks of the projects the person can read (a token
 * tied to some projects counts those); whoever does not see milestones
 * gets `not_found`.
 */
export async function cycleProgress(
	ctx: Ctx,
	actor: Actor,
	scope: ProgressScope,
): Promise<ProgressDTO> {
	if ("milestoneId" in scope) {
		const milestone = await loadMilestoneFor(
			ctx,
			actor,
			scope.milestoneId,
			"milestone.read",
		);
		const readable = await readableProjectIds(
			ctx,
			actor,
			milestone.workspaceId,
		);
		return (
			(await progressOfMilestones(ctx.db, [milestone.id], readable)).get(
				milestone.id,
			) ?? toProgress([])
		);
	}
	const { cycle } = await loadCycleFor(
		ctx,
		actor,
		scope.cycleId,
		"project.read",
	);
	return progressOfCycle(ctx.db, cycle);
}
