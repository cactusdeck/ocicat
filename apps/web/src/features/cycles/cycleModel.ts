import { addDays, type CycleDTO, daysBetween } from "@cactusdeck/pulso-shared";
import type { Locale, t as translate } from "../../i18n";
import { formatCalendarDate } from "../tasks/taskDates";

type Translate = typeof translate;

/** Whatever names a cycle: its own name, or "Ciclo N". */
export function cycleLabel(
	cycle: Pick<CycleDTO, "name" | "number">,
	t: Translate,
): string {
	return cycle.name ?? t("cycles.default", { number: cycle.number });
}

/**
 * The current cycle is worked out here, from the list the server answered for the browser's day:
 * the one that is `active` (open and holding today). Never a closed one.
 */
export const currentCycle = (cycles: readonly CycleDTO[]) =>
	cycles.find((c) => c.state === "active");

/** The cycles a task can be put in: every one that is not closed, by start date. */
export const openCycles = (cycles: readonly CycleDTO[]) =>
	cycles.filter((c) => c.state !== "closed");

/**
 * Where the open tasks of `cycle` go when it closes: the next open cycle that starts after it ends
 * (the server's rule), or nothing yet.
 */
export function nextCycle(
	cycles: readonly CycleDTO[],
	cycle: Pick<CycleDTO, "endDate" | "id">,
): CycleDTO | undefined {
	return openCycles(cycles)
		.filter((c) => c.id !== cycle.id && c.startDate > cycle.endDate)
		.sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0];
}

/** The dates a new cycle starts with: the day after the last one (today at the earliest) and the project's length. */
export function proposeDates(
	cycles: readonly Pick<CycleDTO, "endDate">[],
	weeks: number,
	today: string,
): { startDate: string; endDate: string } {
	const last = cycles.reduce<string | null>(
		(max, c) => (max === null || c.endDate > max ? c.endDate : max),
		null,
	);
	let startDate = last === null ? today : addDays(last, 1);
	if (startDate < today) startDate = today;
	return { startDate, endDate: addDays(startDate, weeks * 7 - 1) };
}

/** How the cycle stands against `today`: days left, when it starts, when it ended. */
export function timing(
	cycle: Pick<CycleDTO, "state" | "startDate" | "endDate">,
	today: string,
	t: Translate,
	locale: Locale,
): string | null {
	if (cycle.state === "active") {
		const left = daysBetween(today, cycle.endDate);
		if (left === 0) return t("cycles.timing.endsToday");
		return left === 1
			? t("cycles.timing.dayLeft")
			: t("cycles.timing.daysLeft", { count: left });
	}
	if (cycle.state === "upcoming") {
		const until = daysBetween(today, cycle.startDate);
		return until === 1
			? t("cycles.timing.startsTomorrow")
			: t("cycles.timing.startsIn", { count: until });
	}
	return cycle.state === "ended"
		? t("cycles.timing.ended", {
				date: formatCalendarDate(cycle.endDate, locale),
			})
		: null;
}

/** "5 ene – 18 ene": the days a cycle covers. */
export function cycleDates(
	cycle: Pick<CycleDTO, "startDate" | "endDate">,
	t: Translate,
	locale: Locale,
): string {
	return t("cycles.dates", {
		from: formatCalendarDate(cycle.startDate, locale),
		to: formatCalendarDate(cycle.endDate, locale),
	});
}
