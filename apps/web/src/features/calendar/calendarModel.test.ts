import { describe, expect, it } from "vitest";
import { makeTask } from "../../testing/fixtures";
import {
	addMonths,
	byDay,
	monthGrid,
	monthOf,
	moveDue,
	noDueFilter,
	parseMonth,
} from "./calendarModel";

describe("monthGrid", () => {
	it("February 2026 starting on Monday runs from Monday 26 January to Sunday 8 March", () => {
		const grid = monthGrid("2026-02", 1);
		expect(grid.first).toBe("2026-01-26");
		expect(grid.last).toBe("2026-03-08");
		expect(grid.days).toHaveLength(42);
		expect(grid.days[0]).toBe(grid.first);
		expect(grid.days[41]).toBe(grid.last);
	});

	it("starts on Sunday or Saturday when the workspace says so, always 42 days", () => {
		const sunday = monthGrid("2026-02", 0);
		expect(sunday.first).toBe("2026-02-01");
		expect(sunday.last).toBe("2026-03-14");
		expect(sunday.days).toHaveLength(42);
		const saturday = monthGrid("2026-02", 6);
		expect(saturday.first).toBe("2026-01-31");
		expect(saturday.last).toBe("2026-03-13");
		expect(saturday.days).toHaveLength(42);
	});

	it("every day is the next one, with no gap or repeat (a month that starts the week, a long one)", () => {
		for (const [month, start] of [
			["2026-06", 1],
			["2026-03", 0],
			["2026-08", 6],
			["2027-02", 1],
		] as const) {
			const { days } = monthGrid(month, start);
			expect(days).toHaveLength(42);
			expect(new Set(days).size).toBe(42);
			expect(days).toContain(`${month}-01`);
			expect([...days].sort()).toEqual(days);
		}
		// June 2026 starts on a Monday: the grid starts on the 1st.
		expect(monthGrid("2026-06", 1).first).toBe("2026-06-01");
	});

	it("a leap February has its 29th; a common one does not", () => {
		expect(monthGrid("2028-02", 1).days).toContain("2028-02-29");
		expect(monthGrid("2026-02", 1).days).not.toContain("2026-02-29");
	});
});

describe("months in the address", () => {
	it("reads a real month and nothing else", () => {
		expect(parseMonth("2026-03")).toBe("2026-03");
		expect(parseMonth("2026-13")).toBeNull();
		expect(parseMonth("2026-00")).toBeNull();
		expect(parseMonth("2026-3")).toBeNull();
		expect(parseMonth("marzo")).toBeNull();
		expect(parseMonth(null)).toBeNull();
		// Years 0-999 are left out: no date formatter names them right (Date.UTC makes 0050 into 1950).
		expect(parseMonth("0050-03")).toBeNull();
		expect(parseMonth("0999-12")).toBeNull();
		expect(parseMonth("1000-01")).toBe("1000-01");
	});

	it("steps across years and knows the month of a day", () => {
		expect(addMonths("2026-12", 1)).toBe("2027-01");
		expect(addMonths("2026-01", -1)).toBe("2025-12");
		expect(addMonths("2026-03", 0)).toBe("2026-03");
		expect(addMonths("2026-03", 14)).toBe("2027-05");
		expect(monthOf("2026-03-31")).toBe("2026-03");
	});
});

describe("byDay", () => {
	it("groups the tasks by due date, by priority and then by rank; undated ones are left out", () => {
		const tasks = [
			makeTask({
				number: 1,
				dueDate: "2026-03-05",
				priority: "low",
				rank: "a",
			}),
			makeTask({
				number: 2,
				dueDate: "2026-03-05",
				priority: "urgent",
				rank: "z",
			}),
			makeTask({
				number: 3,
				dueDate: "2026-03-05",
				priority: "low",
				rank: "0",
			}),
			makeTask({ number: 4, dueDate: "2026-03-06", priority: "none" }),
			makeTask({ number: 5, dueDate: null }),
			makeTask({
				number: 6,
				dueDate: "2026-03-05",
				priority: "none",
				rank: "0",
			}),
		];
		const days = byDay(tasks);
		expect(days.get("2026-03-05")?.map((t) => t.id)).toEqual([
			"t2",
			"t3",
			"t1",
			"t6",
		]);
		expect(days.get("2026-03-06")?.map((t) => t.id)).toEqual(["t4"]);
		expect([...days.keys()].sort()).toEqual(["2026-03-05", "2026-03-06"]);
	});
});

describe("moveDue", () => {
	it("moves the start the same days when the new due date falls before it", () => {
		expect(
			moveDue({ startDate: "2026-03-10", dueDate: "2026-03-12" }, "2026-03-05"),
		).toEqual({ dueDate: "2026-03-05", startDate: "2026-03-03" });
	});

	it("keeps the duration across months and years", () => {
		expect(
			moveDue({ startDate: "2026-01-02", dueDate: "2026-01-05" }, "2025-12-30"),
		).toEqual({ dueDate: "2025-12-30", startDate: "2025-12-27" });
	});

	it("sends only the due date without a start, or with a start that is not after the new date", () => {
		expect(
			moveDue({ startDate: null, dueDate: "2026-03-12" }, "2026-03-01"),
		).toEqual({
			dueDate: "2026-03-01",
		});
		expect(
			moveDue({ startDate: "2026-03-10", dueDate: "2026-03-12" }, "2026-03-20"),
		).toEqual({ dueDate: "2026-03-20" });
		expect(
			moveDue({ startDate: "2026-03-10", dueDate: "2026-03-12" }, "2026-03-10"),
		).toEqual({ dueDate: "2026-03-10" });
	});

	it("never leaves the start after the due date", () => {
		// A start without a due date, or one already past it: the start comes to the new day.
		expect(
			moveDue({ startDate: "2026-03-10", dueDate: null }, "2026-03-05"),
		).toEqual({
			dueDate: "2026-03-05",
			startDate: "2026-03-05",
		});
		expect(
			moveDue({ startDate: "2026-03-20", dueDate: "2026-03-12" }, "2026-03-05"),
		).toEqual({ dueDate: "2026-03-05", startDate: "2026-03-05" });
	});
});

describe("noDueFilter", () => {
	it("adds due is none to the address's filter, in place of a due condition that allows it", () => {
		expect(noDueFilter({ conditions: [] })).toEqual({
			conditions: [{ field: "due", op: "is", values: ["none"] }],
		});
		expect(
			noDueFilter({
				conditions: [
					{ field: "priority", op: "is", values: ["high"] },
					{ field: "due", op: "is_not", values: ["overdue"] },
				],
				q: "api",
			}),
		).toEqual({
			conditions: [
				{ field: "priority", op: "is", values: ["high"] },
				{ field: "due", op: "is", values: ["none"] },
			],
			q: "api",
		});
		expect(
			noDueFilter({
				conditions: [{ field: "due", op: "is", values: ["today", "none"] }],
			}),
		).toEqual({ conditions: [{ field: "due", op: "is", values: ["none"] }] });
	});

	it("is null when the address's filter already leaves the undated tasks out", () => {
		expect(
			noDueFilter({
				conditions: [{ field: "due", op: "is", values: ["overdue"] }],
			}),
		).toBeNull();
		expect(
			noDueFilter({
				conditions: [{ field: "due", op: "is_not", values: ["none"] }],
			}),
		).toBeNull();
	});
});
