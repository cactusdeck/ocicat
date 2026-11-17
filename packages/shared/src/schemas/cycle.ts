import { z } from "zod";
import { addDays } from "../dates";
import { CalendarDate } from "./task";

/** A cycle lasts at most this many weeks (84 days, both ends included). */
export const CYCLE_MAX_WEEKS = 12;
/** Default of `projects.cycle_weeks`. */
export const CYCLE_WEEKS_DEFAULT = 2;
/** Range of `projects.cycle_weeks`. */
export const CYCLE_WEEKS_MIN = 1;
export const CYCLE_WEEKS_MAX = 8;

/**
 * Derived, never stored (only `closedAt` is): `upcoming` before the start,
 * `active` from the start to the end day included, `ended` after it while
 * waiting for the hand-over, `closed` once `closedAt` is set.
 */
export const CYCLE_STATES = ["upcoming", "active", "ended", "closed"] as const;
export const CycleState = z.enum(CYCLE_STATES);
export type CycleState = z.infer<typeof CycleState>;

/**
 * The last day a cycle keeps when it is closed on `today`: its planned end once that is over, or
 * the day before `today` when it closes early (never before its first day, so an upcoming cycle
 * keeps only that day). The days it gives back are free for the next cycle.
 */
export function closedEndDate(
	cycle: { startDate: string; endDate: string },
	today: string,
): string {
	let end = addDays(today, -1);
	if (end < cycle.startDate) end = cycle.startDate;
	if (end > cycle.endDate) end = cycle.endDate;
	return end;
}

/** A cycle created after `lastEnd` (the last day any cycle of the project holds) starts the day after, never before `today`. */
export function nextCycleStart(lastEnd: string, today: string): string {
	const start = addDays(lastEnd, 1);
	return start < today ? today : start;
}

export const CYCLE_NAME_MAX = 60;
/** A blank name means "no name" (the interface shows "Ciclo N"). */
const CycleName = z
	.string()
	.trim()
	.max(CYCLE_NAME_MAX)
	.transform((v) => (v === "" ? null : v))
	.nullable();

/** What a closed cycle kept when its open tasks moved on. */
export const CycleSummary = z.object({
	done: z.number(),
	canceled: z.number(),
	carried: z.number(),
	points: z.object({ done: z.number(), total: z.number() }),
});
export type CycleSummary = z.infer<typeof CycleSummary>;

export const CycleDTO = z.object({
	id: z.string(),
	projectId: z.string(),
	number: z.number().int(),
	name: z.string().nullable(),
	startDate: CalendarDate,
	endDate: CalendarDate,
	state: CycleState,
	closedAt: z.number().nullable(),
	summary: CycleSummary.nullable(),
});
export type CycleDTO = z.infer<typeof CycleDTO>;

/**
 * Without dates the cycle starts the day after the project's last one (today
 * for the first) and lasts the project's `cycleWeeks`. Only `startDate` keeps
 * that duration; `endDate` alone is rejected.
 */
export const CreateCycleInput = z.object({
	name: CycleName.optional(),
	startDate: CalendarDate.optional(),
	endDate: CalendarDate.optional(),
});
export type CreateCycleInput = z.infer<typeof CreateCycleInput>;

export const UpdateCycleInput = z
	.object({
		name: CycleName.optional(),
		startDate: CalendarDate.optional(),
		endDate: CalendarDate.optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateCycleInput = z.infer<typeof UpdateCycleInput>;

/** The status categories progress counts, in display order. */
export const PROGRESS_CATEGORIES = [
	"unstarted",
	"started",
	"done",
	"canceled",
] as const;
const PerCategory = z.object({
	unstarted: z.number(),
	started: z.number(),
	done: z.number(),
	canceled: z.number(),
});

/**
 * Progress of a cycle (or milestone): tasks and points per status category;
 * a task without estimate counts 0 points. `percent` is whole, 0 to 100:
 * done / (total - canceled) in tasks, 0 when nothing is left to count.
 */
export const ProgressDTO = z.object({
	tasks: PerCategory,
	points: PerCategory,
	percent: z.number().int().min(0).max(100),
});
export type ProgressDTO = z.infer<typeof ProgressDTO>;

export const CycleDetailDTO = CycleDTO.extend({ progress: ProgressDTO });
export type CycleDetailDTO = z.infer<typeof CycleDetailDTO>;
