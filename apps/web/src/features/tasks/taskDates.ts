import type { Locale } from "../../i18n";

/** Today as a `YYYY-MM-DD` calendar day in the viewer's time zone (task dates are calendar days, not instants). */
export function todayISO(now: Date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "15 ene" this year, "15 ene 2020" otherwise; the day never shifts with the time zone. */
export function formatCalendarDate(
	day: string,
	locale: Locale,
	now: Date = new Date(),
): string {
	const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
	const value = new Date(Date.UTC(year, month - 1, date));
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		...(year === now.getFullYear() ? {} : { year: "numeric" }),
		timeZone: "UTC",
	}).format(value);
}
