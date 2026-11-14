import type { Locale } from "../../i18n";
import { formatDate } from "../common/dates";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "hace 5 minutos", "ayer"; from a week on, the calendar date. Never in the future. */
export function formatRelative(ms: number, now: number, locale: Locale) {
	const age = Math.max(0, now - ms);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (age < MINUTE) return rtf.format(0, "second");
	if (age < HOUR) return rtf.format(-Math.floor(age / MINUTE), "minute");
	if (age < DAY) return rtf.format(-Math.floor(age / HOUR), "hour");
	if (age < 7 * DAY) return rtf.format(-Math.floor(age / DAY), "day");
	return formatDate(ms, locale);
}

/** The exact moment, for the `title` of a relative time. */
export function formatAbsolute(ms: number, locale: Locale) {
	return new Intl.DateTimeFormat(locale, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(new Date(ms));
}
