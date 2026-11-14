import type { PersonDTO } from "@cactusdeck/pulso-shared";

/** "@Ana Pérez" (as typed in the box) to the id it stands for. */
export type MentionMap = Map<string, string>;

/** Same shape the server reads (`<@id>`, see `extractMentionIds` in shared). */
const WIRE_MENTION = /<@([A-Za-z0-9-]{1,64})>/g;
const escapeRegExp = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The text to send: every "@Name" that was inserted from the list becomes `<@id>`.
 * A name only counts at a word start and when no letter follows it, so an e-mail address or "@Anabel"
 * is never read as a mention of "@Ana".
 */
export function toWire(text: string, mentions: MentionMap): string {
	if (mentions.size === 0) return text;
	// Longest first, so "@Ana Pérez" wins over "@Ana"; one pass, so a result is never rescanned.
	const names = [...mentions.keys()].sort((a, b) => b.length - a.length);
	const pattern = new RegExp(
		`(?<![\\p{L}\\p{N}_])(?:${names.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`,
		"gu",
	);
	return text.replace(pattern, (name) => `<@${mentions.get(name)}>`);
}

/** A stored comment as editable text: `<@id>` becomes "@Name" again (unknown people stay as they were). */
export function fromWire(
	body: string,
	people: readonly PersonDTO[],
): { text: string; mentions: MentionMap } {
	const byId = new Map(people.map((p) => [p.id, p]));
	const mentions: MentionMap = new Map();
	const text = body.replace(WIRE_MENTION, (whole, id: string) => {
		const person = byId.get(id);
		if (!person) return whole;
		const name = `@${person.name}`;
		mentions.set(name, id);
		return name;
	});
	return { text, mentions };
}

/** The "@word" the caret is in, or null: the word ends at the first space, so a finished mention closes the list. */
export function activeMentionQuery(
	text: string,
	caret: number,
): { start: number; query: string } | null {
	for (let i = caret - 1; i >= 0; i--) {
		const ch = text.charAt(i);
		if (/\s/.test(ch)) return null;
		if (ch === "@") {
			const before = text.charAt(i - 1);
			if (i > 0 && !/\s/.test(before)) return null;
			return { start: i, query: text.slice(i + 1, caret) };
		}
	}
	return null;
}
