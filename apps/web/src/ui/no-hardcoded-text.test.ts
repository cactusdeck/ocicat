import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..");
const roots = ["ui", "features", "app"].map((d) => join(src, d));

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

const LETTERS = "[A-Za-zÀ-ÿ]";
/** `{"text"}`, not an attribute value (`prop={"x"}` is preceded by `=`). */
const EXPRESSION_LITERAL = new RegExp(
	`(?<!=)\\{\\s*(["'\`])([^"'\`]*${LETTERS}[^"'\`]*)\\1\\s*\\}`,
	"g",
);
/** Visible-text attributes given a string literal, in quotes or braces. */
const TEXT_ATTRIBUTE = new RegExp(
	`\\b(?:aria-label|placeholder|title|alt)=(?:"([^"]*${LETTERS}[^"]*)"|'([^']*${LETTERS}[^']*)'|\\{\\s*(["'\`])([^"'\`]*${LETTERS}[^"'\`]*)\\3\\s*\\})`,
	"g",
);

/** Literal user-visible text in JSX: text nodes, `{"strings"}` and text attributes. */
function findJsxText(source: string): string[] {
	let code = source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:])\/\/.*$/gm, "$1");
	const found: string[] = [];
	for (const m of code.matchAll(EXPRESSION_LITERAL))
		found.push((m[2] ?? "").trim());
	for (const m of code.matchAll(TEXT_ATTRIBUTE)) {
		found.push((m[1] ?? m[2] ?? m[4] ?? "").trim());
	}
	// Drop {expressions}, innermost first, so only literal text is left.
	for (let prev = ""; prev !== code; ) {
		prev = code;
		code = code.replace(/\{[^{}]*\}/g, "");
	}
	for (const m of code.matchAll(/>([^<>=;]*[A-Za-zÀ-ÿ][^<>=;]*)</g)) {
		const text = (m[1] ?? "").trim();
		if (text && !ALLOW_TEXT.has(text)) found.push(text);
	}
	return found;
}

describe("no hard-coded UI text", () => {
	it("detector catches literal JSX text", () => {
		expect(findJsxText("<p>Hello</p>")).toEqual(["Hello"]);
		expect(findJsxText("<p>{t('x')}</p>")).toEqual([]);
		expect(findJsxText("<p>\n  Hello world\n</p>")).toEqual(["Hello world"]);
		expect(findJsxText("<p>{a} and {b}</p>")).toEqual(["and"]);
		expect(findJsxText('<p>{"Save"}</p>')).toEqual(["Save"]);
		expect(findJsxText("<p>{`Save`}</p>")).toEqual(["Save"]);
		expect(findJsxText('<i aria-label="Close" />')).toEqual(["Close"]);
		expect(findJsxText('<input placeholder="Name" />')).toEqual(["Name"]);
		expect(findJsxText('<b title={"Hi"} />')).toEqual(["Hi"]);
		expect(findJsxText("<img alt='Logo' />")).toEqual(["Logo"]);
		expect(findJsxText('<i aria-label={t("x")} className="a b" />')).toEqual(
			[],
		);
		expect(findJsxText('<i className={"a b"} data-x="Foo" />')).toEqual([]);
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
