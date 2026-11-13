import type { Locale } from "../../i18n";

export function formatDate(ms: number, locale: Locale): string {
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		year: "numeric",
	}).format(new Date(ms));
}
