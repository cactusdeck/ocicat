import { describe, expect, it } from "vitest";
import { makeTask } from "../../testing/fixtures";
import { windowOf } from "../roadmap/roadmapModel";
import {
	barBox,
	dayAtX,
	edgePx,
	isBroken,
	MOVE_ZONE_PX,
	newSpan,
	resizeSpan,
	shiftSpan,
	spanOf,
	timelineRows,
	visibleRows,
} from "./timelineModel";

describe("spans", () => {
	it("a task with both dates spans them; with one, that day; with none, nothing", () => {
		expect(spanOf({ startDate: "2026-03-03", dueDate: "2026-03-05" })).toEqual({
			start: "2026-03-03",
			end: "2026-03-05",
		});
		expect(spanOf({ startDate: null, dueDate: "2026-03-05" })).toEqual({
			start: "2026-03-05",
			end: "2026-03-05",
		});
		expect(spanOf({ startDate: "2026-03-03", dueDate: null })).toEqual({
			start: "2026-03-03",
			end: "2026-03-03",
		});
		expect(spanOf({ startDate: null, dueDate: null })).toBeNull();
	});

	it("moving shifts both ends; a new span is the day and two more", () => {
		expect(shiftSpan({ start: "2026-03-30", end: "2026-04-01" }, 2)).toEqual({
			start: "2026-04-01",
			end: "2026-04-03",
		});
		expect(newSpan("2026-02-27")).toEqual({
			start: "2026-02-27",
			end: "2026-03-01",
		});
	});

	it("an edge never passes the other one: the start cannot go after the end", () => {
		const one = { start: "2026-03-03", end: "2026-03-05" };
		expect(resizeSpan(one, "end", 1)).toEqual({ ...one, end: "2026-03-06" });
		expect(resizeSpan(one, "start", -2)).toEqual({
			...one,
			start: "2026-03-01",
		});
		expect(resizeSpan(one, "start", 9)).toEqual({
			start: "2026-03-05",
			end: "2026-03-05",
		});
		expect(resizeSpan(one, "end", -9)).toEqual({
			start: "2026-03-03",
			end: "2026-03-03",
		});
	});

	it("a dependency is broken when the blocked task starts before the blocker ends", () => {
		const blocker = { start: "2026-03-01", end: "2026-03-05" };
		expect(isBroken(blocker, { start: "2026-03-06", end: "2026-03-08" })).toBe(
			false,
		);
		expect(isBroken(blocker, { start: "2026-03-05", end: "2026-03-08" })).toBe(
			true,
		);
		expect(isBroken(blocker, { start: "2026-02-01", end: "2026-02-02" })).toBe(
			true,
		);
	});
});

describe("bar boxes", () => {
	const win = windowOf("week", "2026-06-15", 0); // from 2026-06-08, 84 days

	it("are placed in pixels by their days, the end day included", () => {
		expect(barBox(win, { start: "2026-06-10", end: "2026-06-12" }, 32)).toEqual(
			{
				left: 64,
				width: 96,
				clippedStart: false,
				clippedEnd: false,
				edge: null,
			},
		);
	});

	it("are clipped at the window and say so", () => {
		const box = barBox(win, { start: "2026-06-01", end: "2026-06-09" }, 32);
		expect(box).toMatchObject({ left: 0, width: 64, clippedStart: true });
		expect(
			barBox(win, { start: "2026-08-30", end: "2026-09-30" }, 32),
		).toMatchObject({ clippedEnd: true, width: 32 });
		expect(
			barBox(win, { start: "2027-01-01", end: "2027-01-02" }, 32).edge,
		).toBe("after");
	});

	it("a one-day bar at the quarter zoom is still wide enough to hold and see", () => {
		const quarter = windowOf("quarter", "2026-06-15", 0);
		const box = barBox(quarter, { start: "2026-06-15", end: "2026-06-15" }, 2);
		expect(box.width).toBeGreaterThanOrEqual(12);
	});

	it("every bar keeps a middle to move it by, between two ends to resize it by", () => {
		const quarter = windowOf("quarter", "2026-06-15", 0);
		const month = windowOf("month", "2026-06-15", 0);
		const boxes = [
			barBox(quarter, { start: "2026-06-15", end: "2026-06-15" }, 2),
			barBox(quarter, { start: "2026-06-15", end: "2026-06-20" }, 2),
			barBox(month, { start: "2026-06-15", end: "2026-06-15" }, 6),
			barBox(month, { start: "2026-06-15", end: "2026-06-16" }, 6),
			barBox(win, { start: "2026-06-15", end: "2026-06-15" }, 32),
		];
		for (const box of boxes) {
			const edge = edgePx(box.width);
			expect(edge).toBeGreaterThanOrEqual(4);
			expect(box.width - 2 * edge).toBeGreaterThanOrEqual(MOVE_ZONE_PX);
		}
		// Wide bars get the full ends.
		expect(edgePx(96)).toBe(6);
	});

	it("a point of the lanes is the day under it", () => {
		expect(dayAtX(win, 0, 32)).toBe("2026-06-08");
		expect(dayAtX(win, 31, 32)).toBe("2026-06-08");
		expect(dayAtX(win, 32 * 7 + 1, 32)).toBe("2026-06-15");
	});
});

describe("rows", () => {
	const epicA = makeTask({
		number: 1,
		title: "Épica A",
		type: "epic",
		startDate: "2026-06-10",
		dueDate: "2026-06-30",
		rank: "r2",
	});
	const epicB = makeTask({
		number: 2,
		title: "Épica B",
		type: "epic",
		rank: "r1",
	});
	const inA = makeTask({
		number: 3,
		epicId: "t1",
		startDate: "2026-06-11",
		dueDate: "2026-06-12",
		rank: "r5",
	});
	const subOfA = makeTask({
		number: 4,
		parentId: "t3",
		parentEpicId: "t1",
		startDate: "2026-06-12",
		dueDate: null,
		rank: "r3",
	});
	const inB = makeTask({
		number: 5,
		epicId: "t2",
		startDate: "2026-06-01",
		dueDate: "2026-06-02",
		rank: "r4",
	});
	const loose = makeTask({
		number: 6,
		startDate: "2026-06-20",
		dueDate: "2026-06-21",
		rank: "r0",
	});
	const undated = makeTask({ number: 7, rank: "r6" });
	const epics = [
		{ id: "t2", ref: "PUL-2", title: "Épica B", statusId: "p1-s1" },
		{ id: "t1", ref: "PUL-1", title: "Épica A", statusId: "p1-s1" },
	];

	it("groups dated tasks under their epic (a sub-task under its parent's), epics in their order, the rest last", () => {
		const { rows, undated: tray } = timelineRows(
			[loose, epicA, epicB, inA, subOfA, inB, undated],
			epics,
		);
		expect(rows.map((r) => `${r.kind}:${r.key}`)).toEqual([
			"group:t2",
			"task:t5",
			"group:t1",
			"task:t4",
			"task:t3",
			"group:none",
			"task:t6",
		]);
		// The epic is its group's row, with its bar when it has dates.
		expect(rows[0]).toMatchObject({ kind: "group", task: epicB });
		expect(rows[2]).toMatchObject({ kind: "group", task: epicA });
		// Tasks with no date at all wait in the tray, epics too, in the project's order.
		expect(tray.map((t) => t.id)).toEqual(["t2", "t7"]);
	});

	it("draws no 'no epic' heading when no task has an epic", () => {
		const { rows } = timelineRows([loose], []);
		expect(rows.map((r) => r.key)).toEqual(["t6"]);
	});

	it("an epic with neither dates nor dated tasks has no group", () => {
		const { rows } = timelineRows([epicB, loose], epics);
		expect(rows.map((r) => r.key)).toEqual(["t6"]);
	});
});

describe("visibleRows", () => {
	it("draws only the rows in the box and a few around them", () => {
		expect(visibleRows(0, 360, 1000, 36)).toEqual({ start: 0, end: 20 });
		expect(visibleRows(3600, 360, 1000, 36)).toEqual({ start: 90, end: 120 });
		expect(visibleRows(36_000, 360, 1000, 36)).toEqual({
			start: 990,
			end: 1000,
		});
	});

	it("before the box is measured, draws a screenful", () => {
		expect(visibleRows(0, 0, 1000, 36).end).toBeGreaterThanOrEqual(20);
		expect(visibleRows(0, 0, 5, 36)).toEqual({ start: 0, end: 5 });
	});
});
