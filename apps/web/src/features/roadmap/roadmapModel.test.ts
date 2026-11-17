import { addDays } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	columnGrid,
	hasBar,
	placeDay,
	placeSpan,
	windowOf,
} from "./roadmapModel";

const TODAY = "2026-06-15";

describe("windowOf", () => {
	it("month zoom: twelve months from the month before today", () => {
		const w = windowOf("month", TODAY, 0);
		expect(w.start).toBe("2026-05-01");
		expect(w.end).toBe("2027-05-01");
		expect(w.columns).toHaveLength(12);
		expect(w.columns[0]).toMatchObject({
			start: "2026-05-01",
			end: "2026-06-01",
		});
		expect(w.columns[11]).toMatchObject({ start: "2027-04-01" });
	});

	it("quarter zoom: eight quarters from the quarter before today's", () => {
		const w = windowOf("quarter", TODAY, 0);
		expect(w.start).toBe("2026-01-01");
		expect(w.end).toBe("2028-01-01");
		expect(w.columns).toHaveLength(8);
		expect(w.columns[1]).toMatchObject({ start: "2026-04-01", quarter: 2 });
	});

	it("week zoom: twelve weeks from the Monday of the week before today's", () => {
		// 2026-06-15 is a Monday.
		const w = windowOf("week", TODAY, 0);
		expect(w.start).toBe("2026-06-08");
		expect(w.end).toBe("2026-08-31");
		expect(w.days).toBe(84);
		expect(w.columns).toHaveLength(12);
		expect(w.columns[1]).toMatchObject({
			start: "2026-06-15",
			end: "2026-06-22",
			days: 7,
		});
		expect(windowOf("week", "2026-06-21", 0).start).toBe("2026-06-08");
		// Four weeks per step.
		expect(windowOf("week", TODAY, 1).start).toBe("2026-07-06");
		expect(windowOf("week", TODAY, -1).start).toBe("2026-05-11");
	});

	it("moves by three months (month) or two quarters (quarter) per step, back and forward", () => {
		expect(windowOf("month", TODAY, 1).start).toBe("2026-08-01");
		expect(windowOf("month", TODAY, -1).start).toBe("2026-02-01");
		expect(windowOf("quarter", TODAY, 1).start).toBe("2026-07-01");
		expect(windowOf("quarter", TODAY, -1).start).toBe("2025-07-01");
	});
});

describe("placeSpan", () => {
	const w = windowOf("month", TODAY, 0);
	it("places a span inside the window by its days (end day included)", () => {
		const p = placeSpan(w, "2026-05-01", "2026-05-31");
		expect(p.left).toBe(0);
		expect(p.width).toBeCloseTo((31 / 365) * 100, 5);
		expect(p).toMatchObject({
			clippedStart: false,
			clippedEnd: false,
			edge: null,
		});
	});

	it("clips a span that crosses either border and says so", () => {
		expect(placeSpan(w, "2026-01-01", "2026-05-10")).toMatchObject({
			left: 0,
			clippedStart: true,
			clippedEnd: false,
		});
		expect(placeSpan(w, "2027-04-20", "2027-09-01")).toMatchObject({
			clippedStart: false,
			clippedEnd: true,
		});
	});

	it("clips a three-year span to the whole window", () => {
		expect(placeSpan(w, "2025-01-01", "2028-01-01")).toEqual({
			left: 0,
			width: 100,
			clippedStart: true,
			clippedEnd: true,
			edge: null,
		});
	});

	it("pins a span fully outside the window to the edge it lies beyond", () => {
		expect(placeSpan(w, "2025-01-01", "2025-02-01")).toMatchObject({
			edge: "before",
			left: 0,
			width: 0,
		});
		expect(placeSpan(w, "2028-01-01", "2028-02-01")).toMatchObject({
			edge: "after",
			left: 100,
			width: 0,
		});
	});
});

describe("placeDay", () => {
	const w = windowOf("month", TODAY, 0);
	it("puts a day at its place, or at the edge it lies beyond", () => {
		expect(placeDay(w, "2026-05-01")).toEqual({ left: 0, edge: null });
		expect(placeDay(w, "2026-01-01")).toEqual({ left: 0, edge: "before" });
		expect(placeDay(w, "2030-01-01")).toEqual({ left: 100, edge: "after" });
		expect(placeDay(w, "2026-11-01").left).toBeCloseTo((184 / 365) * 100, 5);
	});
});

describe("hasBar", () => {
	it("needs both dates, the start not after the end", () => {
		expect(hasBar({ startDate: "2026-01-01", dueDate: "2026-01-01" })).toBe(
			true,
		);
		expect(hasBar({ startDate: null, dueDate: "2026-01-01" })).toBe(false);
		expect(hasBar({ startDate: "2026-01-01", dueDate: null })).toBe(false);
		expect(hasBar({ startDate: "2026-02-01", dueDate: "2026-01-01" })).toBe(
			false,
		);
	});
});

describe("columnGrid: columns as wide as their days, so the bars line up with them", () => {
	it("gives each month its own number of days", () => {
		const w = windowOf("month", "2026-02-10", 0);
		// January 2026 to December 2026.
		expect(w.columns.map((c) => c.days)).toEqual([
			31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
		]);
		expect(columnGrid(w).tracks).toBe(
			[31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
				.map((d) => `minmax(0, ${d}fr)`)
				.join(" "),
		);
		const q = windowOf("quarter", "2026-06-15", 0);
		// Q1 2026 holds 90 days, Q2 91, Q3 and Q4 92.
		expect(q.columns.slice(0, 4).map((c) => c.days)).toEqual([90, 91, 92, 92]);
	});

	it("starts each column where placeDay puts its first day, and a month-long span fills its column exactly", () => {
		for (const w of [
			windowOf("month", "2026-02-10", 0),
			windowOf("quarter", "2026-06-15", 0),
		]) {
			const { lines } = columnGrid(w);
			let sum = 0;
			w.columns.forEach((c, i) => {
				expect(lines[i]).toBeCloseTo(placeDay(w, c.start).left, 10);
				const span = placeSpan(w, c.start, addDays(c.end, -1));
				expect(span.left).toBeCloseTo(lines[i] ?? -1, 10);
				expect(span.left + span.width).toBeCloseTo(lines[i + 1] ?? 100, 10);
				sum += span.width;
			});
			expect(sum).toBeCloseTo(100, 10);
		}
		// Not equal widths: March starts later than 2/12 of the year (Feb is short).
		const { lines } = columnGrid(windowOf("month", "2026-02-10", 0));
		expect(lines[2]).toBeCloseTo((100 * 59) / 365, 10);
		expect(lines[2]).not.toBeCloseTo((100 * 2) / 12, 2);
	});
});
