import { afterEach, describe, expect, it, vi } from "vitest";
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

	// A board draws hundreds of due dates at each move: building a formatter per date cost ~60 ms on
	// a board of 400 dated cards (check:perf, plan 03 of E2, task 10).
	it("builds one formatter per language and kind, not one per date", () => {
		const built = vi.spyOn(Intl, "DateTimeFormat");
		const now = new Date(2026, 5, 1);
		for (let day = 1; day <= 28; day++) {
			formatCalendarDate(`2026-02-${String(day).padStart(2, "0")}`, "es", now);
			formatCalendarDate(`2025-02-${String(day).padStart(2, "0")}`, "es", now);
			formatCalendarDate(`2026-03-${String(day).padStart(2, "0")}`, "en", now);
		}
		expect(built.mock.calls.length).toBeLessThanOrEqual(3);
		expect(formatCalendarDate("2026-02-03", "es", now)).toBe("3 feb");
		expect(formatCalendarDate("2025-02-03", "es", now)).toBe("3 feb 2025");
	});
});

afterEach(() => vi.restoreAllMocks());
