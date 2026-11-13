/** Lowercase, no diacritics, single spaces: the form used to compare search text. */
export function normalizeSearch(s: string): string {
	return s
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}
