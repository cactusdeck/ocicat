/** A mention is stored as `<@userId>` inside the Markdown: stable across renames. */
const MENTION_RE = /<@([A-Za-z0-9-]{1,64})>/g;

/** Unique mentioned ids, in order of first appearance. */
export function extractMentionIds(body: string): string[] {
	const ids = new Set<string>();
	for (const match of body.matchAll(MENTION_RE)) {
		if (match[1]) ids.add(match[1]);
	}
	return [...ids];
}
