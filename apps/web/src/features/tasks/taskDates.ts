import type { Locale } from "../../i18n";

/**
 * One formatter per language, with or without the year: building one costs more than formatting,
 * and a board draws hundreds of dates at each move.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: Locale, withYear: boolean): Intl.DateTimeFormat {
	const key = `${locale}:${withYear}`;
	let found = formatters.get(key);
	if (!found) {
		found = new Intl.DateTimeFormat(locale, {
			day: "numeric",
			month: "short",
			...(withYear ? { year: "numeric" } : {}),
			timeZone: "UTC",
		});
		formatters.set(key, found);
	}
	return found;
}

/** "15 ene" this year, "15 ene 2020" otherwise; the day never shifts with the time zone. */
export function formatCalendarDate(
	day: string,
	locale: Locale,
	now: Date = new Date(),
): string {
	const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
	const value = new Date(Date.UTC(year, month - 1, date));
	return formatter(locale, year !== now.getFullYear()).format(value);
}
