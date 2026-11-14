import { describe, expect, it } from "vitest";
import { todayISO } from "../../api/today";
import { formatCalendarDate } from "./taskDates";

describe("task dates", () => {
	it("todayISO is the local calendar day", () => {
		expect(todayISO(new Date(2026, 10, 3, 23, 59))).toBe("2026-11-03");
		expect(todayISO(new Date(2026, 0, 9, 0, 1))).toBe("2026-01-09");
	});

	it("omits the year only for the current one, and never shifts the day", () => {
		const now = new Date(2026, 5, 1);
		expect(formatCalendarDate("2026-01-15", "es", now)).toBe("15 ene");
		expect(formatCalendarDate("2020-01-15", "es", now)).toBe("15 ene 2020");
		expect(formatCalendarDate("2020-12-31", "en", now)).toBe("Dec 31, 2020");
	});
});
