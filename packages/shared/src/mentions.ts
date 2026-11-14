/**
 * A mention is stored as `<@userId>` inside the Markdown: stable across renames.
 * This is the one definition of its shape (server and web build their regular
 * expressions from it); the id is capture group 1. This module must stay free
 * of runtime imports so the web can load it without pulling in the schemas.
 */
export const MENTION_SOURCE = "<@([A-Za-z0-9-]{1,64})>";

/** Most distinct people one comment may mention (each costs a permission check). */
export const MAX_MENTIONS_PER_COMMENT = 50;

/** Unique mentioned ids, in order of first appearance. */
export function extractMentionIds(body: string): string[] {
	const ids = new Set<string>();
	for (const match of body.matchAll(new RegExp(MENTION_SOURCE, "g"))) {
		if (match[1]) ids.add(match[1]);
	}
	return [...ids];
}
