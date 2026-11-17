import { addDays, daysBetween, startOfWeek } from "@cactusdeck/pulso-shared";
import type { Locale } from "../../i18n";

/** The roadmap's scales. */
export const ZOOMS = ["month", "quarter"] as const;
export type Zoom = (typeof ZOOMS)[number];
/** Every scale a time window can be drawn at: the project timeline adds weeks. */
export type ScaleZoom = Zoom | "week";

/** The week zoom: twelve weeks from the Monday of the week before today's, four weeks per step. */
const WEEKS = { columns: 12, stepWeeks: 4, back: 1 } as const;

/** How many columns each zoom draws, and how many a step of "Anterior" / "Siguiente" moves. */
const SHAPE = {
	month: { columns: 12, monthsPer: 1, stepMonths: 3, back: 1 },
	quarter: { columns: 8, monthsPer: 3, stepMonths: 6, back: 1 },
} as const;

export interface RoadmapColumn {
	/** First day, `YYYY-MM-DD`. */
	start: string;
	/** First day after the column. */
	end: string;
	year: number;
	/** 1-12 for the month zoom. */
	month: number;
	/** 1-4 for the quarter zoom. */
	quarter: number;
	/** How many days it holds (28 to 31 for a month, 90 to 92 for a quarter): its share of the width. */
	days: number;
}

export interface RoadmapWindow {
	zoom: ScaleZoom;
	start: string;
	/** First day after the window. */
	end: string;
	columns: RoadmapColumn[];
	days: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The first day of month number `index` counted from year 0 (months may overflow or go below 0). */
function firstOfMonth(index: number): string {
	const year = Math.floor(index / 12);
	return `${String(year).padStart(4, "0")}-${pad(index - year * 12 + 1)}-01`;
}

const monthIndex = (day: string) => {
	const [year = 0, month = 1] = day.split("-").map(Number);
	return year * 12 + month - 1;
};

const columnOf = (start: string, end: string): RoadmapColumn => {
	const [year = 0, month = 1] = start.split("-").map(Number);
	return {
		start,
		end,
		year,
		month,
		quarter: Math.floor((month - 1) / 3) + 1,
		days: daysBetween(start, end),
	};
};

function weekWindow(today: string, offset: number): RoadmapWindow {
	const first = addDays(
		startOfWeek(today),
		(offset * WEEKS.stepWeeks - WEEKS.back) * 7,
	);
	const columns = Array.from({ length: WEEKS.columns }, (_, i) =>
		columnOf(addDays(first, i * 7), addDays(first, (i + 1) * 7)),
	);
	const end = addDays(first, WEEKS.columns * 7);
	return {
		zoom: "week",
		start: first,
		end,
		columns,
		days: daysBetween(first, end),
	};
}

/**
 * The days a roadmap draws: 12 weeks, 12 months or 8 quarters, starting one column before today's
 * and moved by `offset` steps (4 weeks, 3 months or 2 quarters each).
 */
export function windowOf(
	zoom: ScaleZoom,
	today: string,
	offset: number,
): RoadmapWindow {
	if (zoom === "week") return weekWindow(today, offset);
	const shape = SHAPE[zoom];
	const current = monthIndex(today);
	const base =
		current - (current % shape.monthsPer) - shape.back * shape.monthsPer;
	const first = base + offset * shape.stepMonths;
	const columns: RoadmapColumn[] = Array.from(
		{ length: shape.columns },
		(_, i) => {
			const index = first + i * shape.monthsPer;
			return columnOf(
				firstOfMonth(index),
				firstOfMonth(index + shape.monthsPer),
			);
		},
	);
	const start = columns[0]?.start ?? today;
	const end = columns.at(-1)?.end ?? today;
	return { zoom, start, end, columns, days: daysBetween(start, end) };
}

export interface Placement {
	/** Percent of the window, 0 to 100. */
	left: number;
	width: number;
	clippedStart: boolean;
	clippedEnd: boolean;
	/** The span lies wholly before or after the window: it is pinned to that edge. */
	edge: "before" | "after" | null;
}

/** Where a span of days (both ends included) falls in the window, clipped to it. */
export function placeSpan(
	win: RoadmapWindow,
	start: string,
	end: string,
): Placement {
	const from = daysBetween(win.start, start);
	const to = daysBetween(win.start, end) + 1;
	if (to <= 0)
		return {
			left: 0,
			width: 0,
			clippedStart: true,
			clippedEnd: false,
			edge: "before",
		};
	if (from >= win.days)
		return {
			left: 100,
			width: 0,
			clippedStart: false,
			clippedEnd: true,
			edge: "after",
		};
	const left = Math.max(from, 0);
	const right = Math.min(to, win.days);
	return {
		left: (100 * left) / win.days,
		width: (100 * (right - left)) / win.days,
		clippedStart: from < 0,
		clippedEnd: to > win.days,
		edge: null,
	};
}

/** Where a day falls in the window; beyond it, the edge. */
export function placeDay(
	win: RoadmapWindow,
	day: string,
): { left: number; edge: "before" | "after" | null } {
	const at = daysBetween(win.start, day);
	if (at < 0) return { left: 0, edge: "before" };
	if (at >= win.days) return { left: 100, edge: "after" };
	return { left: (100 * at) / win.days, edge: null };
}

/**
 * The columns drawn with the same day arithmetic as `placeSpan` and `placeDay`, so a bar that covers a
 * month fills exactly that month's column: `tracks` is a `grid-template-columns` value (each column as
 * many `fr` as it has days, never widened by its label) and `lines` is where each column starts, in
 * percent of the window.
 */
export function columnGrid(win: RoadmapWindow): {
	tracks: string;
	lines: number[];
} {
	return {
		tracks: win.columns.map((c) => `minmax(0, ${c.days}fr)`).join(" "),
		lines: win.columns.map((c) => placeDay(win, c.start).left),
	};
}

/** A 1px line at each column start (percent of the lane), as one background: the lanes' column lines. */
export function lineBackground(lines: readonly number[]): string {
	const stops = lines.map((at, i) => {
		const next = lines[i + 1] ?? 100;
		return `var(--border) ${at}% calc(${at}% + 1px), transparent calc(${at}% + 1px) ${next}%`;
	});
	return `linear-gradient(to right, ${stops.join(", ")})`;
}

/** An epic is drawn as a bar only with both dates, the start not after the end. */
export const hasBar = (epic: {
	startDate: string | null;
	dueDate: string | null;
}) =>
	epic.startDate !== null &&
	epic.dueDate !== null &&
	epic.startDate <= epic.dueDate;

const parts = (day: string) => {
	const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
	return {
		year,
		month,
		date,
		value: new Date(Date.UTC(year, month - 1, date)),
	};
};

/** "20 de junio" (the year only when it is not the current one): the day never shifts with the time zone. */
export function longDay(day: string, locale: Locale, thisYear: number): string {
	const { year, value } = parts(day);
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "long",
		...(year === thisYear ? {} : { year: "numeric" }),
		timeZone: "UTC",
	}).format(value);
}

/** The short label of a month column: "may 2026". */
export function monthLabel(day: string, locale: Locale): string {
	return new Intl.DateTimeFormat(locale, {
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(parts(day).value);
}

/** The short label of a week column, its Monday: "8 jun". */
export function weekLabel(day: string, locale: Locale): string {
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	}).format(parts(day).value);
}

/** What `formatRange` needs said in words; `sameMonth` carries the day numbers and the month name. */
export type RangeText =
	| { kind: "sameMonth"; from: string; to: string; month: string }
	| { kind: "range"; from: string; to: string };

/** The range "3 to 28 of March" when both ends share a month of this year, else both dates in full. */
export function rangeText(
	start: string,
	end: string,
	locale: Locale,
	thisYear: number,
): RangeText {
	const a = parts(start);
	const b = parts(end);
	if (a.year === b.year && a.month === b.month && a.year === thisYear)
		return {
			kind: "sameMonth",
			from: String(a.date),
			to: String(b.date),
			month: new Intl.DateTimeFormat(locale, {
				month: "long",
				timeZone: "UTC",
			}).format(a.value),
		};
	return {
		kind: "range",
		from: longDay(start, locale, thisYear),
		to: longDay(end, locale, thisYear),
	};
}

export const yearOf = (day: string) => parts(day).year;
