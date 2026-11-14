import { MENTION_SOURCE, type PersonDTO } from "@cactusdeck/pulso-shared";

/** "@Ana Pérez" (as typed in the box) to the id it stands for. */
export type MentionMap = Map<string, string>;

/** The shape the server reads (`<@id>`): the one definition lives in shared. */
const WIRE_MENTION = new RegExp(MENTION_SOURCE, "g");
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

/**
 * The label each person gets in the box. Labels are unique across everyone: real names claim their
 * plain "@Name" first (in order of id); whoever is left gets "@Name (2)", "@Name (3)"... skipping any
 * label already taken. `frozen` (id to label) is kept as it is, so a label never changes owner
 * while it is in use; only people missing from it receive new free labels.
 */
export function mentionLabels(
	people: readonly PersonDTO[],
	frozen: ReadonlyMap<string, string> = new Map(),
): Map<string, string> {
	const labels = new Map(frozen);
	const taken = new Set(labels.values());
	const pending = [...people]
		.filter((p) => !labels.has(p.id))
		.sort((a, b) => (a.id < b.id ? -1 : 1));
	const rest: PersonDTO[] = [];
	for (const person of pending) {
		const plain = `@${person.name}`;
		if (taken.has(plain)) rest.push(person);
		else {
			labels.set(person.id, plain);
			taken.add(plain);
		}
	}
	for (const person of rest) {
		let n = 2;
		while (taken.has(`@${person.name} (${n})`)) n++;
		const label = `@${person.name} (${n})`;
		labels.set(person.id, label);
		taken.add(label);
	}
	return labels;
}

const WORD = /[\p{L}\p{N}_]/u;

/**
 * A stored comment as editable text: `<@id>` becomes its label again; unknown people stay as they were.
 * A mention glued to a letter or digit gets a space on that side, so it is still read back as a mention.
 */
export function fromWire(
	body: string,
	people: readonly PersonDTO[],
	labels: ReadonlyMap<string, string> = mentionLabels(people),
): { text: string; mentions: MentionMap } {
	const mentions: MentionMap = new Map();
	const text = body.replace(
		WIRE_MENTION,
		(whole, id: string, offset: number) => {
			const label = labels.get(id);
			if (!label) return whole;
			mentions.set(label, id);
			const before = body.charAt(offset - 1);
			const after = body.charAt(offset + whole.length);
			return `${before && WORD.test(before) ? " " : ""}${label}${after && WORD.test(after) ? " " : ""}`;
		},
	);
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
