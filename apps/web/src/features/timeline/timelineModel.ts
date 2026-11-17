import {
	addDays,
	daysBetween,
	type TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import type { EpicInfo } from "../../api/search";
import { DENSITY_METRICS, type Density } from "../../app/density";
import {
	placeSpan,
	type RoadmapWindow,
	type ScaleZoom,
} from "../roadmap/roadmapModel";

export const TIMELINE_ZOOMS = [
	"week",
	"month",
	"quarter",
] as const satisfies readonly ScaleZoom[];
export type TimelineZoom = (typeof TIMELINE_ZOOMS)[number];

/** How wide a day is at each zoom, in pixels: the drag of a bar is measured in these. */
export const DAY_PX: Record<TimelineZoom, number> = {
	week: 32,
	month: 6,
	quarter: 2,
};

/**
 * How tall every row is (px) at each density, so the rows out of view need not be drawn to know
 * where they are. Compact rows are the list's own (`--row-h`, from the same number).
 */
export const ROW_PX: Record<Density, number> = {
	comfortable: 36,
	compact: DENSITY_METRICS.compact.rowH,
};
/** The middle of every bar (px) that moves it: the ends never cover it. */
export const MOVE_ZONE_PX = 12;
/** The widest an end of a bar gets (px); holding an end changes that date only. */
const EDGE_PX = 6;
/** The narrowest an end gets (px), so it can still be held. */
const MIN_EDGE_PX = 4;
/**
 * A bar is never narrower than this (px): a one-day bar at the quarter zoom must still have a
 * middle to move it by and two ends to resize it by.
 */
export const MIN_BAR_PX = MOVE_ZONE_PX + 2 * MIN_EDGE_PX;

/** How wide each end of a bar `width` px wide is: as wide as it can be without covering the middle. */
export const edgePx = (width: number) =>
	Math.max(0, Math.min(EDGE_PX, Math.floor((width - MOVE_ZONE_PX) / 2)));
/** A task scheduled from the tray ends this many days after the day it starts. */
export const NEW_SPAN_DAYS = 2;
/** Rows drawn beyond each edge of the box. */
const OVERSCAN = 10;
/** The height assumed for the box before it is measured. */
const UNMEASURED_PX = 720;

/** Two calendar days, both included; `start` is never after `end`. */
export interface Span {
	start: string;
	end: string;
}

/** The days a task covers: both dates, or its one date; null with none. */
export function spanOf(task: {
	startDate: string | null;
	dueDate: string | null;
}): Span | null {
	const start = task.startDate ?? task.dueDate;
	const end = task.dueDate ?? task.startDate;
	if (start === null || end === null) return null;
	return start <= end ? { start, end } : { start: end, end: start };
}

export const shiftSpan = (span: Span, days: number): Span => ({
	start: addDays(span.start, days),
	end: addDays(span.end, days),
});

/** Moves one end by `days`; it stops at the other end, so the start is never after the end. */
export function resizeSpan(
	span: Span,
	edge: "start" | "end",
	days: number,
): Span {
	// Calendar days compare as numbers of days, not as text.
	const length = daysBetween(span.start, span.end);
	if (edge === "start")
		return {
			start: addDays(span.start, Math.min(days, length)),
			end: span.end,
		};
	return { start: span.start, end: addDays(span.end, Math.max(days, -length)) };
}

/** What a task dropped on `day` from the tray gets: that day and two more. */
export const newSpan = (day: string): Span => ({
	start: day,
	end: addDays(day, NEW_SPAN_DAYS),
});

export const sameSpan = (a: Span, b: Span) =>
	a.start === b.start && a.end === b.end;

/** A blocked task that starts on or before the day its blocker ends breaks the dependency. */
export const isBroken = (blocker: Span, blocked: Span) =>
	blocked.start <= blocker.end;

export interface BarBox {
	/** Pixels from the start of the window. */
	left: number;
	width: number;
	clippedStart: boolean;
	clippedEnd: boolean;
	/** The span lies wholly before or after the window. */
	edge: "before" | "after" | null;
}

/** Where a span is drawn, in pixels, cut at the window; never thinner than `MIN_BAR_PX`. */
export function barBox(win: RoadmapWindow, span: Span, dayPx: number): BarBox {
	const place = placeSpan(win, span.start, span.end);
	const total = win.days * dayPx;
	const left = (place.left / 100) * total;
	const width = (place.width / 100) * total;
	return {
		left: Math.round(left * 100) / 100,
		width:
			place.edge === null
				? Math.max(Math.round(width * 100) / 100, MIN_BAR_PX)
				: 0,
		clippedStart: place.clippedStart,
		clippedEnd: place.clippedEnd,
		edge: place.edge,
	};
}

/** Pixels from the window's first day to the start of `day` (negative before the window). */
export const xOfDay = (win: RoadmapWindow, day: string, dayPx: number) =>
	daysBetween(win.start, day) * dayPx;

/** The day under a point `x` pixels into the lanes. */
export const dayAtX = (win: RoadmapWindow, x: number, dayPx: number) =>
	addDays(win.start, Math.floor(x / dayPx));

export type TimelineRow =
	| {
			kind: "group";
			key: string;
			/** Null for the tasks with no epic. */
			epicId: string | null;
			epic: EpicInfo | undefined;
			/** The epic itself when it was loaded: its bar heads the group when it has dates. */
			task: TaskSummaryDTO | null;
	  }
	| { kind: "task"; key: string; task: TaskSummaryDTO };

const NO_EPIC = "none";
const byRank = (a: TaskSummaryDTO, b: TaskSummaryDTO) =>
	a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;

/**
 * The rows of the timeline: the dated tasks grouped by epic (a sub-task under its parent's), each
 * group headed by its epic, epics in the project's order and the tasks with no epic last; and the
 * tasks with no date at all, for the tray. Everything else in the project's order.
 */
export function timelineRows(
	tasks: readonly TaskSummaryDTO[],
	epics: readonly EpicInfo[],
): { rows: TimelineRow[]; undated: TaskSummaryDTO[] } {
	const sorted = [...tasks].sort(byRank);
	const undated = sorted.filter((task) => spanOf(task) === null);
	const loadedEpics = new Map(
		sorted.filter((t) => t.type === "epic").map((t) => [t.id, t]),
	);
	const members = new Map<string, TaskSummaryDTO[]>();
	for (const task of sorted) {
		if (task.type === "epic" || spanOf(task) === null) continue;
		const key = task.epicId ?? task.parentEpicId ?? NO_EPIC;
		const list = members.get(key);
		if (list) list.push(task);
		else members.set(key, [task]);
	}
	const known = new Map(epics.map((e) => [e.id, e]));
	const order = [
		...epics.map((e) => e.id),
		...[...loadedEpics.keys()].filter((id) => !known.has(id)),
		...[...members.keys()].filter(
			(id) => id !== NO_EPIC && !known.has(id) && !loadedEpics.has(id),
		),
	];
	const rows: TimelineRow[] = [];
	for (const id of order) {
		const task = loadedEpics.get(id) ?? null;
		const inside = members.get(id) ?? [];
		if (inside.length === 0 && (task === null || spanOf(task) === null))
			continue;
		rows.push({
			kind: "group",
			key: id,
			epicId: id,
			epic: known.get(id),
			task,
		});
		for (const t of inside) rows.push({ kind: "task", key: t.id, task: t });
	}
	const loose = members.get(NO_EPIC) ?? [];
	if (loose.length > 0 && rows.length > 0)
		rows.push({
			kind: "group",
			key: NO_EPIC,
			epicId: null,
			epic: undefined,
			task: null,
		});
	for (const t of loose) rows.push({ kind: "task", key: t.id, task: t });
	return { rows, undated };
}

/** The rows to draw for a box scrolled `scrollTop` px and `height` px tall: those in view and some more. */
export function visibleRows(
	scrollTop: number,
	height: number,
	count: number,
	rowPx: number,
): { start: number; end: number } {
	const seen = height > 0 ? height : UNMEASURED_PX;
	const first = Math.floor(Math.max(0, scrollTop) / rowPx);
	const last = Math.ceil((Math.max(0, scrollTop) + seen) / rowPx);
	return {
		start: Math.min(count, Math.max(0, first - OVERSCAN)),
		end: Math.min(count, last + OVERSCAN),
	};
}
