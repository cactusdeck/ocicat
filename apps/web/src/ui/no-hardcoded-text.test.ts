import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..");
const roots = ["ui", "features"].map((d) => join(src, d));

/** Files or exact strings allowed to contain visible literal text. */
const ALLOW_TEXT = new Set<string>([]);

function walk(dir: string): string[] {
	try {
		statSync(dir);
	} catch {
		return [];
	}
	return readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) return walk(p);
		return p.endsWith(".tsx") && !p.endsWith(".test.tsx") ? [p] : [];
	});
}

/** JSX text nodes with letters: the text between `>` and `<`. */
function findJsxText(source: string): string[] {
	let code = source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:])\/\/.*$/gm, "$1");
	// Drop {expressions}, innermost first, so only literal text is left.
	for (let prev = ""; prev !== code; ) {
		prev = code;
		code = code.replace(/\{[^{}]*\}/g, "");
	}
	const found: string[] = [];
	for (const m of code.matchAll(/>([^<>=;]*[A-Za-zÀ-ÿ][^<>=;]*)</g)) {
		const text = (m[1] ?? "").trim();
		if (text && !ALLOW_TEXT.has(text)) found.push(text);
	}
	return found;
}

describe("no hard-coded UI text", () => {
	it("detector catches literal JSX text", () => {
		expect(findJsxText("<p>Hola</p>")).toEqual(["Hola"]);
		expect(findJsxText("<p>{t('x')}</p>")).toEqual([]);
		expect(findJsxText("<p>\n  Hello world\n</p>")).toEqual(["Hello world"]);
		expect(findJsxText("<p>{a} and {b}</p>")).toEqual(["and"]);
	});

	it("ui/ and features/ components only render text through t()", () => {
		const offenders: string[] = [];
		for (const file of roots.flatMap(walk)) {
			for (const text of findJsxText(readFileSync(file, "utf8"))) {
				offenders.push(`${relative(src, file)}: "${text}"`);
			}
		}
		expect(offenders).toEqual([]);
	});
});
