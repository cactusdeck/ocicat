/** What the app calls itself unless an extension's brand renames it: never the installation's name. */
export const DEFAULT_APP_NAME = "Ocicat";
/** What the MCP server calls itself unless an extension's brand renames it. */
export const DEFAULT_MCP_NAME = "ocicat";

/** Lowercase, no diacritics, single spaces: the form used to compare search text. */
export function normalizeSearch(s: string): string {
	return s
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

const CLIENT_NAME_MAX = 60;

/** A name a client reports about itself, as the history keeps it: printable, short, never empty. */
export function cleanClientName(raw: string | undefined): string | null {
	if (!raw) return null;
	const clean = Array.from(raw)
		.filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
		.join("")
		.trim();
	return clean === ""
		? null
		: Array.from(clean).slice(0, CLIENT_NAME_MAX).join("");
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
