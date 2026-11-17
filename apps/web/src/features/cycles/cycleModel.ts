import {
	addDays,
	type CycleDTO,
	closedEndDate,
	daysBetween,
	nextCycleStart,
} from "@cactusdeck/pulso-shared";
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
 * What closing `cycle` on `today` does, by the server's rule (`closeAndCarry`): the last day it keeps
 * (the day before today when it closes early, its first day at the earliest), the next open cycle that
 * starts after that, which gets its open tasks, and, when there is none, the day a new one would start.
 */
export function closeOutcome(
	cycles: readonly CycleDTO[],
	cycle: Pick<CycleDTO, "startDate" | "endDate" | "id">,
	today: string,
): {
	endDate: string;
	early: boolean;
	next: CycleDTO | undefined;
	newStart: string;
} {
	const endDate = closedEndDate(cycle, today);
	const next = openCycles(cycles)
		.filter((c) => c.id !== cycle.id && c.startDate > endDate)
		.sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0];
	const lastEnd = cycles.reduce(
		(max, c) => (c.id !== cycle.id && c.endDate > max ? c.endDate : max),
		endDate,
	);
	return {
		endDate,
		early: endDate !== cycle.endDate,
		next,
		newStart: nextCycleStart(lastEnd, today),
	};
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
	const startDate = last === null ? today : nextCycleStart(last, today);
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
