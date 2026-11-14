/** Lowercase, no diacritics, single spaces: the form used to compare search text. */
export function normalizeSearch(s: string): string {
	return s
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

/** Cuts by code points, so an emoji or other surrogate pair is never split. */
export function truncateByCodePoints(
	s: string,
	max: number,
): { text: string; truncated: boolean; total: number } {
	const points = Array.from(s);
	if (points.length <= max)
		return { text: s, truncated: false, total: points.length };
	return {
		text: points.slice(0, max).join(""),
		truncated: true,
		total: points.length,
	};
}
