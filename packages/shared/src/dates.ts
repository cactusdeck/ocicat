import type { DueBucket } from "./filterFields";

// Pure calendar math on `YYYY-MM-DD` strings; "today" always comes as an argument.

function parse(day: string): Date {
	const [y, m, d] = day.split("-").map(Number) as [number, number, number];
	const date = new Date(0);
	date.setUTCFullYear(y, m - 1, d);
	return date;
}

function format(date: Date): string {
	const y = String(date.getUTCFullYear()).padStart(4, "0");
	const m = String(date.getUTCMonth() + 1).padStart(2, "0");
	const d = String(date.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function addDays(day: string, n: number): string {
	const date = parse(day);
	date.setUTCDate(date.getUTCDate() + n);
	return format(date);
}

/** The Sunday of the Monday-to-Sunday week that contains `day`. */
export function endOfWeek(day: string): string {
	const dow = parse(day).getUTCDay(); // 0 = Sunday
	return addDays(day, dow === 0 ? 0 : 7 - dow);
}

/**
 * The days a bucket covers. The four buckets partition the calendar from
 * `today` on: this_week is empty on a Sunday (`from > to`), which is valid.
 */
export function dueRange(
	bucket: Exclude<DueBucket, "overdue" | "none">,
	today: string,
): { from: string; to: string | null } {
	const sunday = endOfWeek(today);
	switch (bucket) {
		case "today":
			return { from: today, to: today };
		case "this_week":
			return { from: addDays(today, 1), to: sunday };
		case "next_week":
			return { from: addDays(sunday, 1), to: addDays(sunday, 7) };
		case "later":
			return { from: addDays(sunday, 8), to: null };
	}
}
