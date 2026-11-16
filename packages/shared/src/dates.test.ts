import { describe, expect, it } from "vitest";
import {
	addDays,
	daysBetween,
	dueRange,
	endOfWeek,
	startOfWeek,
} from "./dates";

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

describe("week start", () => {
	const sunday = "2026-11-15";
	it("endOfWeek ends the week the day belongs to", () => {
		expect(endOfWeek("2026-11-15", 0)).toBe("2026-11-21"); // Sunday starts a new week
		expect(endOfWeek("2026-11-14", 0)).toBe("2026-11-14"); // Saturday
		expect(endOfWeek("2026-11-15", 6)).toBe("2026-11-20"); // Sat-start: Sunday..Friday
		expect(endOfWeek("2026-11-14", 6)).toBe("2026-11-20"); // Saturday starts
		expect(endOfWeek("2026-11-13", 6)).toBe("2026-11-13"); // Friday ends it
		expect(endOfWeek("2026-11-15", 1)).toBe("2026-11-15");
	});
	it("Monday start: this_week is empty on a Sunday", () => {
		expect(dueRange("this_week", sunday, 1)).toEqual({
			from: "2026-11-16",
			to: "2026-11-15",
		});
	});
	it("Sunday start", () => {
		expect(dueRange("this_week", sunday, 0)).toEqual({
			from: "2026-11-16",
			to: "2026-11-21",
		});
		expect(dueRange("next_week", sunday, 0)).toEqual({
			from: "2026-11-22",
			to: "2026-11-28",
		});
		expect(dueRange("later", sunday, 0)).toEqual({
			from: "2026-11-29",
			to: null,
		});
	});
	it("Saturday start", () => {
		expect(dueRange("this_week", sunday, 6)).toEqual({
			from: "2026-11-16",
			to: "2026-11-20",
		});
		expect(dueRange("next_week", sunday, 6)).toEqual({
			from: "2026-11-21",
			to: "2026-11-27",
		});
		expect(dueRange("later", sunday, 6)).toEqual({
			from: "2026-11-28",
			to: null,
		});
	});
});

describe("startOfWeek", () => {
	it("returns the first day of the week that contains the day", () => {
		expect(startOfWeek("2026-11-13")).toBe("2026-11-09"); // Friday -> Monday
		expect(startOfWeek("2026-11-09")).toBe("2026-11-09"); // Monday
		expect(startOfWeek("2026-11-15")).toBe("2026-11-09"); // Sunday
		expect(startOfWeek("2026-11-13", 0)).toBe("2026-11-08"); // Sunday-first
		expect(startOfWeek("2026-11-08", 0)).toBe("2026-11-08");
		expect(startOfWeek("2026-11-13", 6)).toBe("2026-11-07"); // Saturday-first
		expect(startOfWeek("2027-01-01")).toBe("2026-12-28");
	});
});

describe("daysBetween", () => {
	it("counts the days from a to b, negative when b is earlier", () => {
		expect(daysBetween("2026-11-13", "2026-11-13")).toBe(0);
		expect(daysBetween("2026-11-13", "2026-11-14")).toBe(1);
		expect(daysBetween("2026-11-14", "2026-11-13")).toBe(-1);
		expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
		expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
		expect(daysBetween("2026-01-01", "2027-01-01")).toBe(365);
	});
});
