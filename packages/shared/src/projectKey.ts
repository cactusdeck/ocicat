import { slugify } from "./slug";

const MAX_KEY_LENGTH = 10;

/** A free project key for `name`: initials or first letters, numbered if taken. */
export function suggestProjectKey(
	name: string,
	taken: readonly string[],
): string {
	const words = slugify(name)
		.split("-")
		.filter((w) => w.length > 0);
	let base =
		words.length >= 2
			? words
					.slice(0, 3)
					.map((w) => w.charAt(0))
					.join("")
			: (words[0] ?? "").slice(0, 3);
	base = base.toUpperCase().replace(/^[0-9]+/, "");
	if (base.length < 2) base = "PRJ";
	const used = new Set(taken);
	if (!used.has(base)) return base;
	for (let n = 2; ; n++) {
		const suffix = String(n);
		const candidate = base.slice(0, MAX_KEY_LENGTH - suffix.length) + suffix;
		if (!used.has(candidate)) return candidate;
	}
}
