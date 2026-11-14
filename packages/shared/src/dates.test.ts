import { describe, expect, it } from "vitest";
import { addDays, dueRange, endOfWeek } from "./dates";

describe("addDays", () => {
	it("crosses month and year boundaries both ways", () => {
		expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
		expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
		expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
		expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
		expect(addDays("2026-11-13", 0)).toBe("2026-11-13");
		expect(addDays("2026-11-13", 30)).toBe("2026-12-13");
	});
});

describe("endOfWeek", () => {
	it("returns the Sunday of the Monday-to-Sunday week", () => {
		expect(endOfWeek("2026-11-13")).toBe("2026-11-15"); // Friday
		expect(endOfWeek("2026-11-15")).toBe("2026-11-15"); // Sunday
		expect(endOfWeek("2026-11-09")).toBe("2026-11-15"); // Monday
		expect(endOfWeek("2026-11-16")).toBe("2026-11-22"); // next Monday
		expect(endOfWeek("2026-12-30")).toBe("2027-01-03");
	});
});

describe("dueRange", () => {
	it("today is a single day", () => {
		expect(dueRange("today", "2026-11-13")).toEqual({
			from: "2026-11-13",
			to: "2026-11-13",
		});
	});

	it("this_week runs from tomorrow to Sunday, and is empty on Sunday", () => {
		expect(dueRange("this_week", "2026-11-13")).toEqual({
			from: "2026-11-14",
			to: "2026-11-15",
		});
		const sunday = dueRange("this_week", "2026-11-15");
		expect(sunday.to).not.toBeNull();
		expect(sunday.from > (sunday.to as string)).toBe(true);
	});

	it("next_week is the following Monday to Sunday", () => {
		expect(dueRange("next_week", "2026-11-13")).toEqual({
			from: "2026-11-16",
			to: "2026-11-22",
		});
	});

	it("later starts the Monday after next and has no end", () => {
		expect(dueRange("later", "2026-11-13")).toEqual({
			from: "2026-11-23",
			to: null,
		});
	});

	it("partitions the calendar with no gaps or overlaps", () => {
		const buckets = ["today", "this_week", "next_week", "later"] as const;
		for (let i = 0; i < 7; i++) {
			const today = addDays("2026-11-09", i);
			for (let d = 0; d <= 30; d++) {
				const day = addDays(today, d);
				const hits = buckets.filter((b) => {
					const r = dueRange(b, today);
					return day >= r.from && (r.to === null || day <= r.to);
				});
				expect(hits, `${day} with today=${today}`).toHaveLength(1);
			}
		}
	});
});
