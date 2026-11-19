/**
 * A task reference inside free text (a pull request's title, body or branch, a
 * commit message): `KEY-N` in any case, not glued to a letter or digit before
 * it nor to a digit after it, so `PUL-123` never reads as `PUL-12` and `XPUL-1`
 * is not `PUL-1`. Same key shape as `parseTaskRef`.
 */
const REF_IN_TEXT =
	/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,9})(?![0-9])/g;

/**
 * The task references in `text` whose key is one of `keys` (upper case; a
 * project's current and older keys), each once, in order of appearance, at
 * most `max`. A word that holds an address (`://`) is skipped: a link to
 * `https://x/PUL-12` does not name the task.
 */
export function extractTaskRefs(
	text: string,
	keys: ReadonlySet<string>,
	max = 20,
): { key: string; number: number }[] {
	const out: { key: string; number: number }[] = [];
	if (max <= 0 || keys.size === 0) return out;
	const seen = new Set<string>();
	for (const word of text.split(/\s+/)) {
		if (word === "" || word.includes("://")) continue;
		for (const m of word.matchAll(REF_IN_TEXT)) {
			const key = m[1]?.toUpperCase();
			const number = Number(m[2]);
			if (!key || !keys.has(key) || !Number.isSafeInteger(number)) continue;
			const id = `${key}-${number}`;
			if (seen.has(id)) continue;
			seen.add(id);
			out.push({ key, number });
			if (out.length >= max) return out;
		}
	}
	return out;
}
