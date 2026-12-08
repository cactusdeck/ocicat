// Keeps untranslated Spanish out: only the `es` side of a bilingual text (and what
// the allow list names) may be in Spanish. A baseline holds what is still to be
// translated; it only shrinks.
// Usage: node scripts/check-spanish.mjs [--root <dir>] [--allow <json>]
//   [--baseline <json>] [--write-baseline] [--prune-baseline]
//   [--corpus <glob>]... [--corpus-root <dir>]
import { execFileSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Lexer (TypeScript 7 has no JavaScript API).
// ---------------------------------------------------------------------------

const IDENT = /[\p{ID_Start}$_#][\p{ID_Continue}$‌‍]*/uy;
const NUMBER = /\.?\d[\w.]*/y;
const PUNCT = /===|!==|\.\.\.|=>|==|!=|\?\.|\?\?|&&|\|\||\+\+|--|[\s\S]/y;
const JSX_NAME = /[\p{ID_Start}$_][\p{ID_Continue}$.:-]*/uy;
// After one of these words an expression starts: `/` opens a regex, `<` an element.
const BEFORE_EXPRESSION = new Set([
	"return",
	"typeof",
	"case",
	"of",
	"in",
	"delete",
	"void",
	"throw",
	"new",
	"instanceof",
	"yield",
	"await",
	"else",
	"do",
	"default",
]);
const ESCAPES = {
	n: "\n",
	t: "\t",
	r: "\r",
	b: "\b",
	f: "\f",
	v: "\v",
	0: "\0",
};

function unescapeJs(raw) {
	return raw.replace(
		/\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|(\r\n|\n)|([\s\S]))/g,
		(_, point, unit, byte, newline, char) => {
			if (newline) return "";
			const hex = point ?? unit ?? byte;
			if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
			return ESCAPES[char] ?? char;
		},
	);
}

/**
 * Tokens of a TypeScript or JavaScript source.
 *
 * `{ type, value, line, endLine }`, where `type` is `ident`, `number`, `string`,
 * `template`, `regex`, `punct`, `comment`, `jsx` or `jsxtext`.
 * - `string`: `value` without quotes, escapes decoded; `attr` names the JSX
 *   attribute it is the value of.
 * - `template`: one token; `value` has `${}` where each expression was, and
 *   `expressions` holds the tokens of each one.
 * - `jsx`: one token per outermost element; `tokens` holds tag and attribute
 *   names (`ident`), attribute strings, `jsxtext`, comments and the code of
 *   each `{…}` between its two brace puncts.
 */
export function lex(source, { jsx = false } = {}) {
	const starts = [0];
	for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1))
		starts.push(i + 1);
	const lineOf = (pos) => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (starts[mid] <= pos) low = mid;
			else high = mid - 1;
		}
		return low + 1;
	};
	const token = (type, value, from, to, extra) => ({
		type,
		value,
		line: lineOf(from),
		endLine: lineOf(Math.max(from, to - 1)),
		...extra,
	});
	const fail = (what, pos) => {
		throw new SyntaxError(
			`unterminated or unexpected ${what} at line ${lineOf(pos)}`,
		);
	};
	const match = (re, pos) => {
		re.lastIndex = pos;
		return re.exec(source)?.[0];
	};

	function comment(pos, out) {
		let end;
		if (source[pos + 1] === "/") {
			end = source.indexOf("\n", pos);
			if (end < 0) end = source.length;
		} else {
			end = source.indexOf("*/", pos + 2);
			if (end < 0) fail("comment", pos);
			end += 2;
		}
		out.push(token("comment", source.slice(pos, end), pos, end));
		return end;
	}

	const isComment = (pos) =>
		source[pos] === "/" && (source[pos + 1] === "/" || source[pos + 1] === "*");

	function expressionStarts(out) {
		let i = out.length - 1;
		while (i >= 0 && out[i].type === "comment") i--;
		const prev = out[i];
		if (!prev) return true;
		const before = out[i - 1];
		if (prev.type === "punct") {
			if (prev.value === ")" || prev.value === "]") return false;
			if (prev.value === "++" || prev.value === "--") return false;
			// `value! / 2`: a postfix `!` ends an expression.
			if (prev.value === "!" && before)
				return !(
					before.type === "ident" ||
					before.value === ")" ||
					before.value === "]"
				);
			return true;
		}
		return (
			prev.type === "ident" &&
			BEFORE_EXPRESSION.has(prev.value) &&
			before?.value !== "."
		);
	}

	function quoted(pos, out) {
		const quote = source[pos];
		let i = pos + 1;
		while (source[i] !== quote) {
			if (i >= source.length || source[i] === "\n") fail("string", pos);
			i += source[i] === "\\" ? 2 : 1;
		}
		out.push(token("string", unescapeJs(source.slice(pos + 1, i)), pos, i + 1));
		return i + 1;
	}

	function template(pos, out) {
		const expressions = [];
		let value = "";
		let chunk = pos + 1;
		let i = pos + 1;
		while (source[i] !== "`") {
			if (i >= source.length) fail("template", pos);
			if (source[i] === "\\") i += 2;
			else if (source[i] === "$" && source[i + 1] === "{") {
				value += `${unescapeJs(source.slice(chunk, i))}\${}`;
				const inner = [];
				i = code(i + 2, inner, true) + 1;
				expressions.push(inner);
				chunk = i;
			} else i++;
		}
		value += unescapeJs(source.slice(chunk, i));
		out.push(token("template", value, pos, i + 1, { expressions }));
		return i + 1;
	}

	// The end of a regex literal, or -1 when the line closes first (a division).
	function regexEnd(pos) {
		let inClass = false;
		for (let i = pos + 1; i < source.length && source[i] !== "\n"; i++) {
			if (source[i] === "\\") i++;
			else if (source[i] === "[") inClass = true;
			else if (source[i] === "]") inClass = false;
			else if (source[i] === "/" && !inClass) {
				let end = i + 1;
				while (/[a-z]/.test(source[end] ?? "")) end++;
				return end;
			}
		}
		return -1;
	}

	// `{…}` inside an element: the position after its closing brace.
	function container(pos, out) {
		out.push(token("punct", "{", pos, pos + 1));
		const end = code(pos + 1, out, true);
		out.push(token("punct", "}", end, end + 1));
		return end + 1;
	}

	function skipSpace(pos, out) {
		let i = pos;
		for (;;) {
			if (/\s/.test(source[i] ?? "")) i++;
			else if (isComment(i)) i = comment(i, out);
			else return i;
		}
	}

	function element(pos, out) {
		let i = skipSpace(pos + 1, out);
		const name = match(JSX_NAME, i);
		if (name) {
			out.push(token("ident", name, i, i + name.length));
			i += name.length;
		}
		// Type arguments: `<Select<Option> …>`.
		if (name && source[i] === "<") {
			let depth = 0;
			do {
				if (source[i] === "<") depth++;
				else if (source[i] === ">" && source[i - 1] !== "=") depth--;
				i++;
				if (i >= source.length) fail("type arguments", pos);
			} while (depth > 0);
		}
		for (;;) {
			i = skipSpace(i, out);
			if (source.startsWith("/>", i)) return i + 2;
			if (source[i] === ">") break;
			if (source[i] === "{") {
				i = container(i, out);
				continue;
			}
			const attr = match(JSX_NAME, i);
			if (!attr) fail("element", i);
			out.push(token("ident", attr, i, i + attr.length));
			i = skipSpace(i + attr.length, out);
			if (source[i] !== "=") continue;
			i = skipSpace(i + 1, out);
			if (source[i] === '"' || source[i] === "'") {
				const end = source.indexOf(source[i], i + 1);
				if (end < 0) fail("attribute", i);
				out.push(
					token("string", source.slice(i + 1, end), i, end + 1, { attr }),
				);
				i = end + 1;
			} else if (source[i] === "{") i = container(i, out);
			else if (source[i] === "<") i = element(i, out);
			else fail("attribute", i);
		}
		i++;
		for (;;) {
			if (i >= source.length) fail("element", pos);
			if (source.startsWith("</", i)) {
				const end = source.indexOf(">", i);
				if (end < 0) fail("closing tag", i);
				return end + 1;
			}
			if (source[i] === "<") i = element(i, out);
			else if (source[i] === "{") i = container(i, out);
			else {
				let end = i;
				while (
					end < source.length &&
					source[end] !== "<" &&
					source[end] !== "{"
				)
					end++;
				const text = source.slice(i, end);
				if (text.trim()) {
					const from = i + text.search(/\S/);
					out.push(
						token("jsxtext", text.trim(), from, i + text.trimEnd().length),
					);
				}
				i = end;
			}
		}
	}

	// Reads code into `out`; with `nested`, returns at the unmatched `}`.
	function code(pos, out, nested) {
		let i = pos;
		let depth = 0;
		while (i < source.length) {
			const c = source[i];
			if (/\s/.test(c)) i++;
			else if (isComment(i)) i = comment(i, out);
			else if (c === '"' || c === "'") i = quoted(i, out);
			else if (c === "`") i = template(i, out);
			else if (c === "/" && expressionStarts(out) && regexEnd(i) > 0) {
				const end = regexEnd(i);
				out.push(token("regex", source.slice(i, end), i, end));
				i = end;
			} else if (
				jsx &&
				c === "<" &&
				expressionStarts(out) &&
				/^<(>|[A-Za-z_$])/.test(source.slice(i, i + 2)) &&
				// `<T,>(x)` and `<T extends X>(x)` are type parameters.
				!/^<[A-Za-z_$][\w$]*\s*(,|=|extends\b)/.test(source.slice(i, i + 80))
			) {
				const inner = [];
				let end;
				try {
					end = element(i, inner);
				} catch (error) {
					// `<T>(x) => x` in a type: not an element after all.
					if (!/^<[A-Z]\w?>\s*\(/.test(source.slice(i, i + 12))) throw error;
					out.push(token("punct", "<", i, i + 1));
					i++;
					continue;
				}
				out.push(token("jsx", "", i, end, { tokens: inner }));
				i = end;
			} else {
				const word = match(IDENT, i);
				const number = word ? undefined : match(NUMBER, i);
				const text = word ?? number ?? match(PUNCT, i);
				if (nested && text === "{") depth++;
				else if (nested && text === "}") {
					if (depth === 0) return i;
					depth--;
				}
				const type = word ? "ident" : number ? "number" : "punct";
				out.push(token(type, text, i, i + text.length));
				i += text.length;
			}
		}
		if (nested) fail("brace", pos);
		return i;
	}

	const tokens = [];
	const shebang = source.startsWith("#!") ? source.indexOf("\n") : 0;
	code(Math.max(0, shebang), tokens, false);
	return tokens;
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

const WORD_LIST = new URL("./spanish-words.txt", import.meta.url);
const ENGLISH_STOPS = new Set(
	"the a an of to is are and or not it its that this with for on be as in by if was were when which what has have can from at one only so".split(
		" ",
	),
);
const ACCENTED = /[áéíóúñ]/i;

let vocabulary;
// Sections of the list: `# function words`, `# stop words`, `# words`.
function words() {
	if (vocabulary) return vocabulary;
	const all = new Set();
	const stops = new Set();
	const functions = new Set();
	let section = null;
	for (const raw of readFileSync(WORD_LIST, "utf8").split("\n")) {
		const line = raw.trim();
		if (line === "# function words") section = [all, stops, functions];
		else if (line === "# stop words") section = [all, stops];
		else if (line === "# words") section = [all];
		else if (line && !line.startsWith("#"))
			for (const set of section) set.add(line);
	}
	vocabulary = { all, stops, functions };
	return vocabulary;
}

// What is quoted on purpose: «Sin asignar», “Hecho”, "Hecho".
const QUOTED =
	/«[^«»]{0,300}»|“[^“”]{0,300}”|"[^"\n]{0,300}(?:\n[^"\n]{0,300})?"/g;
const CODE_SPAN = /`[^`]{0,300}`/g;
const blank = (segment) => segment.replace(/[^\n]/g, " ");

const stripQuotes = (text) =>
	text.replace(CODE_SPAN, blank).replace(QUOTED, blank);

/** Whether a text reads as Spanish. */
export function isSpanish(text) {
	const clean = text
		.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ")
		// `${}` of a template and `${name}`; what `${X:?message}` says is read.
		.replace(/\$\{(?:[A-Za-z_][\w.]*)?\}/g, " ")
		.replace(/\{[\w.-]*\}/g, " ")
		.replace(CODE_SPAN, " ");
	if (/[¿¡]/.test(clean)) return true;
	const found = (clean.match(/\p{L}+/gu) ?? []).filter((w) => w.length > 1);
	if (found.some((w) => ACCENTED.test(w))) return true;
	const { all, stops, functions } = words();
	const lower = found.map((w) => w.toLowerCase());
	const listed = lower.filter((w) => all.has(w)).length;
	if (!lower.some((w) => all.has(w) && !functions.has(w))) return false;
	// «Hecho», «Crear tarea»: nothing in it is anything but Spanish.
	if (listed === lower.length) return true;
	const english = lower.filter((w) => ENGLISH_STOPS.has(w)).length;
	// «Crear token», «Cliente desconocido»: one telling word and no English around it.
	const telling = (w) => w.length > 4 && all.has(w) && !stops.has(w);
	if (english === 0 && lower.some(telling)) return true;
	const spanish = lower.filter((w) => stops.has(w)).length;
	return listed > 1 && (english === 0 || spanish > english);
}

/** The camelCase and snake_case parts of a name. */
const partsOf = (name) =>
	name
		.replace(/(\p{Ll}|\d)(\p{Lu})/gu, "$1 $2")
		.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
		.match(/\p{L}+/gu) ?? [];

const isSpanishName = (name) =>
	partsOf(name).some(
		(part) =>
			(part.length > 1 && ACCENTED.test(part)) ||
			(part.length > 3 && words().all.has(part.toLowerCase())),
	);

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
export const TEST_FILE =
	/\.(test|spec)\.[^/]+$|(^|\/)(testing|test|e2e|fixtures)\//;
const DEFAULT_CORPUS = ["**/i18n/es.ts", "**/messages/es.ts"];

const normalize = (text) => text.replace(/\s+/g, " ").trim();

function globToRegExp(glob) {
	const source = glob
		.split(/(\*\*\/|\*\*|\*|\?)/)
		.map((part) => {
			if (part === "**/") return "(?:.*/)?";
			if (part === "**") return ".*";
			if (part === "*") return "[^/]*";
			if (part === "?") return "[^/]";
			return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
		})
		.join("");
	return new RegExp(`^${source}$`);
}

export function listFiles(root) {
	return execFileSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	)
		.split("\0")
		.filter(Boolean);
}

// Regular files only: a link could point outside the root.
export function readSource(root, path) {
	const full = join(root, path);
	try {
		if (!lstatSync(full).isFile()) return null;
	} catch {
		return null; // tracked and deleted
	}
	return readFileSync(full, "utf8");
}

function lexFile(path, source) {
	try {
		return lex(source, { jsx: /\.(tsx|jsx)$/.test(path) });
	} catch (error) {
		throw new SyntaxError(`${path}: ${error.message}`);
	}
}

// ---------------------------------------------------------------------------
// Structure of the code: which strings are the Spanish or English side, and
// which name a test.
// ---------------------------------------------------------------------------

const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);
const isPunct = (t, value) => t?.type === "punct" && t.value === value;
const isLiteral = (t) => t?.type === "string" || t?.type === "template";

// The index of the `,`, `;` or closing bracket that ends the expression at `from`.
function expressionEnd(tokens, from) {
	let depth = 0;
	let i = from;
	for (; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.type !== "punct") continue;
		if (OPEN.has(t.value)) depth++;
		else if (CLOSE.has(t.value)) {
			if (depth === 0) break;
			depth--;
		} else if (depth === 0 && (t.value === "," || t.value === ";")) break;
	}
	return i;
}

const TEST_CALLS = new Set(["test", "it", "describe", "suite"]);
const TABLED = new Set(["each", "for", "skipIf", "runIf"]);

function markTestName(tokens, at) {
	let i = at + 1;
	let tabled = false;
	while (isPunct(tokens[i], ".") && tokens[i + 1]?.type === "ident") {
		tabled ||= TABLED.has(tokens[i + 1].value);
		i += 2;
	}
	if (tabled) {
		if (tokens[i]?.type === "template") i++;
		else if (isPunct(tokens[i], "(")) {
			let depth = 0;
			do {
				if (OPEN.has(tokens[i].value) && tokens[i].type === "punct") depth++;
				else if (CLOSE.has(tokens[i].value) && tokens[i].type === "punct")
					depth--;
				i++;
			} while (depth > 0 && i < tokens.length);
		}
	}
	if (isPunct(tokens[i], "(") && isLiteral(tokens[i + 1]))
		tokens[i + 1].testName = true;
}

// Sets `side` ("es" | "en") and `testName` on the tokens of one list.
function annotate(all) {
	const tokens = all.filter((t) => t.type !== "comment");
	const side = (from, to, value) => {
		for (let i = from; i < to; i++) tokens[i].side = value;
	};
	tokens.forEach((t, i) => {
		const previous = tokens[i - 1];
		const next = tokens[i + 1];
		if (
			(t.type === "ident" || t.type === "string") &&
			(t.value === "es" || t.value === "en") &&
			isPunct(next, ":") &&
			(!previous || isPunct(previous, "{") || isPunct(previous, ","))
		)
			side(i + 2, expressionEnd(tokens, i + 2), t.value);
		if (t.type !== "ident" || isPunct(previous, ".")) return;
		if (t.value === "pick" && isPunct(next, "(")) {
			const first = expressionEnd(tokens, i + 2);
			if (!isPunct(tokens[first], ",")) return;
			const second = expressionEnd(tokens, first + 1);
			side(first + 1, second, "es");
			if (isPunct(tokens[second], ","))
				side(second + 1, expressionEnd(tokens, second + 1), "en");
		}
		if (TEST_CALLS.has(t.value)) markTestName(tokens, i);
	});
	for (const t of all) {
		if (t.type === "jsx") annotate(t.tokens);
		if (t.type === "template") t.expressions.forEach(annotate);
	}
}

// Every token, with the side it inherits from what contains it.
function* walk(tokens, inherited) {
	for (const t of tokens) {
		const side = t.side ?? inherited;
		yield [t, side];
		if (t.type === "jsx") yield* walk(t.tokens, side);
		if (t.type === "template")
			for (const inner of t.expressions) yield* walk(inner, side);
	}
}

const CONSTANT = /^[A-Z][A-Z0-9_]+$/;
const COMPARISON = new Set(["===", "!==", "==", "!="]);
const isMember = (t) => isPunct(t, ".") || isPunct(t, "?.");

// The lines where a `.message` is compared with a literal or a constant.
function messageComparisons(all) {
	const tokens = all.filter((t) => t.type !== "comment");
	const lines = [];
	// `a.b.c` around `i`, walking left or right.
	const chainStart = (i) => {
		while (isMember(tokens[i - 1]) && tokens[i - 2]?.type === "ident") i -= 2;
		return i;
	};
	const chainEnd = (i) => {
		while (isMember(tokens[i + 1]) && tokens[i + 2]?.type === "ident") i += 2;
		return i;
	};
	const isFixed = (t) =>
		isLiteral(t) || (t?.type === "ident" && CONSTANT.test(t.value));
	// Where `(e as Failure)?.message` starts: its cast is no end of the chain.
	const operandStart = (i) => {
		let start = chainStart(i);
		while (isMember(tokens[start - 1]) && isPunct(tokens[start - 2], ")")) {
			let depth = 0;
			let open = start - 2;
			for (; open > 0; open--) {
				if (isPunct(tokens[open], ")")) depth++;
				else if (isPunct(tokens[open], "(") && --depth === 0) break;
			}
			start = open;
		}
		return start;
	};
	const isMessage = (i) =>
		tokens[i]?.type === "ident" &&
		tokens[i].value === "message" &&
		isMember(tokens[i - 1]) &&
		tokens[operandStart(i) - 1]?.value !== "typeof";
	tokens.forEach((t, i) => {
		if (t.type === "punct" && COMPARISON.has(t.value)) {
			const leftHead =
				tokens[i - 1]?.type === "ident"
					? tokens[chainStart(i - 1)]
					: tokens[i - 1];
			const right = tokens[i + 1];
			const rightLast = right?.type === "ident" ? chainEnd(i + 1) : i + 1;
			if (
				(isMessage(i - 1) && isFixed(right)) ||
				(isMessage(rightLast) && isFixed(leftHead))
			)
				lines.push(t.line);
		}
	});
	for (const t of all) {
		if (t.type === "jsx") lines.push(...messageComparisons(t.tokens));
		if (t.type === "template")
			for (const inner of t.expressions)
				lines.push(...messageComparisons(inner));
	}
	return lines;
}

// ---------------------------------------------------------------------------
// The corpus: the Spanish the product says. A test may repeat it.
// ---------------------------------------------------------------------------

const PLACEHOLDER = /\$\{[^}]*\}|\{[\w.-]*\}/;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function createCorpus(entries) {
	const texts = [...new Set(entries.map(normalize))].filter(Boolean);
	const exact = new Set(texts);
	const joined = `\n${texts.join("\n")}\n`;
	const patterns = [];
	for (const text of texts) {
		const parts = text.split(new RegExp(PLACEHOLDER, "g"));
		const fixed = parts.join("").replace(/[^\p{L}]/gu, "").length;
		if (parts.length > 1 && fixed > 3)
			patterns.push({
				fixed,
				re: new RegExp(`^${parts.map(escapeRegExp).join("[^\\n]*?")}$`),
			});
	}
	const found = new Map();
	return {
		has(raw) {
			const text = normalize(raw);
			let known = found.get(text);
			if (known !== undefined) return known;
			// `Hola ${name}` is in the corpus when its fixed parts are, in one entry.
			const parts = text
				.split(new RegExp(PLACEHOLDER, "g"))
				.filter((p) => p.trim());
			known =
				exact.has(text) ||
				(text.length > 3 && !text.includes("\n") && joined.includes(text)) ||
				(parts.join("").length > 3 &&
					parts.length > 0 &&
					parts.join("") !== text &&
					new RegExp(parts.map(escapeRegExp).join("[^\\n]*?")).test(joined)) ||
				// A pattern that is mostly placeholder («{n} de {m}») proves nothing.
				patterns.some((p) => p.fixed * 3 >= text.length && p.re.test(text));
			found.set(text, known);
			return known;
		},
	};
}

// Strings of a token list, with `"a" + "b"` read as one.
function literals(tokens, keep) {
	const flat = [...walk(tokens)].filter(([t]) => t.type !== "comment");
	const out = [];
	for (let i = 0; i < flat.length; i++) {
		const [t, side] = flat[i];
		if (!isLiteral(t) || !keep(side)) continue;
		let value = t.value;
		while (isPunct(flat[i + 1]?.[0], "+") && isLiteral(flat[i + 2]?.[0])) {
			value += flat[i + 2][0].value;
			i += 2;
		}
		out.push(value);
	}
	return out;
}

/**
 * The Spanish corpus of one or more repositories: the values of the files the
 * globs match, plus the `es` side of every bilingual text outside tests.
 */
export function buildCorpus(roots, globs = DEFAULT_CORPUS) {
	const catalogues = globs.map(globToRegExp);
	const entries = [];
	for (const root of roots) {
		for (const path of listFiles(root)) {
			if (!CODE_FILE.test(path)) continue;
			const catalogue = catalogues.some((re) => re.test(path));
			if (!catalogue && TEST_FILE.test(path)) continue;
			const source = readSource(root, path);
			if (source === null) continue;
			if (!catalogue && !/\bes\b|\bpick\(/.test(source)) continue;
			const tokens = lexFile(path, source);
			annotate(tokens);
			entries.push(...literals(tokens, (side) => catalogue || side === "es"));
		}
	}
	return createCorpus(entries);
}

// ---------------------------------------------------------------------------
// Scanners, one per kind of file.
// ---------------------------------------------------------------------------

// What a regular expression spells: classes and syntax out, letters kept.
const spelled = (literal) =>
	literal
		.slice(1, literal.lastIndexOf("/"))
		.replace(/\\[pP]\{[^}]*\}|\(\?<[^>=!]*>/g, " ")
		// `[Cc]opia` spells «Copia»; a range or a negated class spells nothing.
		.replace(/\[((?:\\.|[^\]\\])*)\]/g, (_, set) =>
			/^\p{L}/u.test(set) && !/-|\\/.test(set) ? set[0] : " ",
		)
		.replace(/\\./g, " ")
		.replace(/[^\p{L}¿¡]+/gu, " ");

// «'Sin épica'» inside a test name; an apostrophe touches a letter.
const SINGLE_QUOTED = /(?<![\p{L}\p{N}])'[^'\n]{1,80}'(?![\p{L}\p{N}])/gu;

function scanCode(path, source, corpus, add) {
	const tokens = lexFile(path, source);
	annotate(tokens);
	const isTest = TEST_FILE.test(path);
	const comments = [];
	for (const [t, side] of walk(tokens)) {
		if (t.type === "comment") comments.push(t);
		else if (t.type === "ident") {
			if (isSpanishName(t.value)) add(t.line, "identifier", t.value);
		} else if (isLiteral(t) || t.type === "jsxtext") {
			if (t.testName) {
				const name = stripQuotes(t.value).replace(SINGLE_QUOTED, " ");
				if (isSpanish(name)) add(t.line, "test-name", t.value);
			} else if (!isSpanish(t.value)) continue;
			else if (isTest) {
				if (!corpus.has(t.value)) add(t.line, "test-data", t.value);
			} else if (side === "en") add(t.line, "en-text", t.value);
			else if (side !== "es") add(t.line, "string", t.value);
		}
		if (t.type === "regex" && !isTest && side !== "es") {
			if (isSpanish(spelled(t.value)))
				add(t.line, side === "en" ? "en-text" : "string", t.value);
		}
	}
	scanComments(comments, add);
	if (isTest) return;
	const lines = source.split("\n");
	for (const line of messageComparisons(tokens))
		add(line, "message-compare", lines[line - 1]);
}

// Consecutive comment lines are one block, so a quotation may wrap.
function scanComments(comments, add, kind = "comment") {
	const blocks = [];
	for (const c of [...comments].sort((a, b) => a.line - b.line)) {
		const last = blocks.at(-1);
		const joins =
			last &&
			c.line === last.endLine + 1 &&
			c.value.startsWith("//") &&
			last.value.startsWith("//");
		if (joins) {
			last.value += `\n${c.value}`;
			last.endLine = c.endLine;
		} else blocks.push({ ...c });
	}
	for (const block of blocks) {
		const bare = block.value
			.split("\n")
			.map((l) => l.replace(/^\s*(\/\/+|\/\*+|--|\*+(?!\/))\s?|\*+\/\s*$/g, ""))
			.join("\n");
		scanProse(bare, add, kind, { quotes: true, from: block.line });
	}
}

function scanProse(text, add, kind, { quotes, from = 1 }) {
	const original = text.split("\n");
	const stripped = (quotes ? stripQuotes(text) : text).split("\n");
	stripped.forEach((line, i) => {
		if (isSpanish(line)) add(from + i, kind, original[i]);
	});
}

// In a fenced block `"…"` is a string of the code, not a quotation: only «» and “” are.
const TYPOGRAPHIC = /«[^«»]{0,300}»|“[^“”]{0,300}”/g;

function scanMarkdown(source, add) {
	let fence = null;
	const lines = source.split("\n").map((line, i) => {
		const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
		if (fence) {
			if (mark?.startsWith(fence)) fence = null;
			else if (isSpanish(line.replace(TYPOGRAPHIC, " ")))
				add(i + 1, "prose", line);
			return "";
		}
		if (mark) {
			fence = mark;
			return "";
		}
		return line;
	});
	// Quotations are removed paragraph by paragraph: an odd quote stops there.
	let from = 1;
	for (const part of lines.join("\n").split(/(\n[ \t]*\n)/)) {
		scanProse(part, add, "prose", { quotes: true, from });
		from += part.split("\n").length - 1;
	}
}

const SPOKEN_ATTRIBUTE =
	/\s(?:alt|title|aria-label|placeholder)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function scanMarkup(path, source, add) {
	const lineAt = (index) => source.slice(0, index).split("\n").length;
	const report = (index, text) => {
		if (isSpanish(text)) add(lineAt(index), "markup", text);
	};
	let rest = source.replace(
		/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi,
		(_, open, tag, body, close, index) => {
			const first = lineAt(index + open.length);
			if (tag.toLowerCase() === "script")
				for (const [t] of walk(lexFile(path, body)))
					if ((isLiteral(t) || t.type === "comment") && isSpanish(t.value))
						add(first + t.line - 1, "markup", t.value);
			return open + blank(body) + close;
		},
	);
	rest = rest.replace(/<!--([\s\S]*?)-->/g, (all, body, index) => {
		report(index, stripQuotes(body));
		return blank(all);
	});
	for (const m of rest.matchAll(SPOKEN_ATTRIBUTE))
		report(m.index + 1, m[1] ?? m[2]);
	for (const m of rest.matchAll(/(?<=>|^)[^<>]+(?=<|$)/g))
		report(m.index + Math.max(0, m[0].search(/\S/)), m[0]);
}

function scanData(path, source, corpus, add) {
	const quotedStrings = path.endsWith(".json");
	source.split("\n").forEach((line, i) => {
		const fragments = quotedStrings
			? [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => unescapeJs(m[1]))
			: line.split(/[,;\t]/).map((cell) => cell.replace(/^"|"\s*$/g, ""));
		if (fragments.some((f) => isSpanish(f) && !corpus.has(f)))
			add(i + 1, "test-data", line);
	});
}

// Comments read as prose; the strings a browser or a database shows, as they are.
function scanStyleOrSql(path, source, add) {
	const pattern = path.endsWith(".sql")
		? /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g
		: /\/\*[\s\S]*?\*\/|\bcontent\s*:\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g;
	const comments = [];
	for (const m of source.matchAll(pattern)) {
		const line = source.slice(0, m.index).split("\n").length;
		if (/^(--|\/\*)/.test(m[0]))
			comments.push({
				value: m[0],
				line,
				endLine: line + m[0].split("\n").length - 1,
			});
		else {
			const value = m[0].slice(m[0].search(/["']/) + 1, -1);
			if (isSpanish(value)) add(line, "prose", value);
		}
	}
	scanComments(comments, add, "prose");
}

// Every text file is read: a type nobody named is read line by line.
function scanContent(path, source, corpus, add) {
	if (CODE_FILE.test(path)) scanCode(path, source, corpus, add);
	else if (source.includes("\0")) return;
	else if (/\.(html|svg)$/.test(path)) scanMarkup(path, source, add);
	else if (/\.(md|txt)$/.test(path)) scanMarkdown(source, add);
	else if (/\.(css|sql)$/.test(path)) scanStyleOrSql(path, source, add);
	else if (
		/\.(json|csv)$/.test(path) &&
		(TEST_FILE.test(path) || path.startsWith("mcp-evals/"))
	)
		scanData(path, source, corpus, add);
	else scanProse(source, add, "prose", { quotes: false });
}

/**
 * Every untranslated text under `root`, minus what `allow` names.
 * A hit is `{ path, line, kind, text }`. The entries of `allow.texts` that
 * excused something are added to `used`. The files in `skip` hold Spanish on
 * purpose: the allow list and the baseline themselves.
 */
export function scan(
	root,
	{ allow, corpus = buildCorpus([root]), used = new Set(), skip = [] } = {},
) {
	const allowedPaths = (allow?.paths ?? []).map((a) => globToRegExp(a.glob));
	const allowedTexts = new Map();
	for (const entry of allow?.texts ?? [])
		allowedTexts.set(`${entry.path}\0${normalize(entry.text)}`, entry);
	const real = (file) => (existsSync(file) ? realpathSync(file) : null);
	const skipped = new Set(skip.filter(Boolean).map(real));
	const hits = [];
	for (const path of listFiles(root)) {
		if (skipped.has(real(join(root, path)))) continue;
		if (allowedPaths.some((re) => re.test(path))) continue;
		const add = (line, kind, raw) => {
			const text = normalize(raw);
			// An allowed Spanish text is never right as the English side.
			const entry = kind !== "en-text" && allowedTexts.get(`${path}\0${text}`);
			if (entry) used.add(entry);
			else hits.push({ path, line, kind, text });
		};
		const source = readSource(root, path);
		if (source === null) continue;
		if (path.split(/[/.]/).some(isSpanishName)) add(0, "filename", path);
		scanContent(path, source, corpus, add);
	}
	return hits;
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

const keyOf = (e) => `${e.path}\0${e.kind}\0${e.text}`;
const order = (a, b) =>
	keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0;

// One entry per line and per occurrence, sorted: diffs only ever lose lines.
function formatBaseline(entries) {
	const lines = [...entries]
		.sort(order)
		.map(({ path, kind, text }) => JSON.stringify({ path, kind, text }));
	return lines.length ? `[\n${lines.join(",\n")}\n]\n` : "[]\n";
}

// Matches hits against the baseline, occurrence by occurrence.
function compare(hits, baseline) {
	const left = new Map();
	for (const e of baseline) left.set(keyOf(e), (left.get(keyOf(e)) ?? 0) + 1);
	const fresh = [];
	const kept = [];
	for (const hit of hits) {
		const count = left.get(keyOf(hit)) ?? 0;
		if (count > 0) {
			left.set(keyOf(hit), count - 1);
			kept.push(hit);
		} else fresh.push(hit);
	}
	const stale = [];
	for (const e of baseline) {
		const count = left.get(keyOf(e)) ?? 0;
		if (count > 0) {
			left.set(keyOf(e), count - 1);
			stale.push(e);
		}
	}
	return { fresh, kept, stale };
}

function readAllow(file) {
	const allow = JSON.parse(readFileSync(file, "utf8"));
	for (const entry of [...(allow.paths ?? []), ...(allow.texts ?? [])])
		if (!entry.why?.trim())
			throw new Error(
				`${file}: an entry without a reason: ${JSON.stringify(entry)}`,
			);
	return allow;
}

function parseArgs(argv) {
	const options = { corpus: [] };
	const valued = [
		"--root",
		"--allow",
		"--baseline",
		"--corpus",
		"--corpus-root",
	];
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i];
		if (flag === "--write-baseline") options.write = true;
		else if (flag === "--prune-baseline") options.prune = true;
		else if (valued.includes(flag) && argv[i + 1] !== undefined) {
			const value = argv[++i];
			if (flag === "--corpus") options.corpus.push(value);
			else options[flag.slice(2)] = value;
		} else throw new Error(`unknown or incomplete argument: ${flag}`);
	}
	return options;
}

function main(argv) {
	const options = parseArgs(argv);
	const root = resolve(options.root ?? ".");
	let allowFile = options.allow;
	let baselineFile = options.baseline;
	if (options.write) {
		allowFile ??= join(root, "scripts/spanish-allow.json");
		if (!existsSync(allowFile)) allowFile = undefined;
		baselineFile ??= join(root, "scripts/spanish-baseline.json");
		if (existsSync(baselineFile))
			throw new Error(
				`${baselineFile} already exists. A baseline only shrinks: use --prune-baseline.`,
			);
	}
	if (options.prune && !baselineFile)
		throw new Error("--prune-baseline needs --baseline <json>");
	const roots = [root];
	if (options["corpus-root"]) roots.push(resolve(options["corpus-root"]));
	const allow = allowFile ? readAllow(allowFile) : undefined;
	const used = new Set();
	const hits = scan(root, {
		allow,
		used,
		skip: [allowFile, baselineFile],
		corpus: buildCorpus(
			roots,
			options.corpus.length ? options.corpus : DEFAULT_CORPUS,
		),
	});
	const unused = (allow?.texts ?? []).filter((entry) => !used.has(entry));
	for (const e of unused)
		console.error(
			`${e.path}: ${e.text} (excuses nothing: remove it from the allow list)`,
		);
	if (options.write) {
		writeFileSync(baselineFile, formatBaseline(hits));
		console.log(`Baseline written: ${hits.length} entries.`);
		return unused.length ? 1 : 0;
	}
	const baseline = baselineFile
		? JSON.parse(readFileSync(baselineFile, "utf8"))
		: [];
	const { fresh, stale } = compare(hits, baseline);
	if (options.prune) {
		const gone = compare(baseline, stale).fresh;
		writeFileSync(baselineFile, formatBaseline(gone));
		console.log(
			`Baseline pruned: ${stale.length} removed, ${gone.length} left.`,
		);
	}
	const short = (text) => (text.length > 80 ? `${text.slice(0, 79)}…` : text);
	for (const h of fresh)
		console.error(`${h.path}:${h.line} ${h.kind}: ${short(h.text)}`);
	if (!options.prune)
		for (const e of stale)
			console.error(
				`${e.path} ${e.kind}: ${short(e.text)} (gone: remove it from the baseline)`,
			);
	const failed =
		unused.length + fresh.length + (options.prune ? 0 : stale.length);
	if (failed === 0) return 0;
	if (fresh.length)
		console.error(
			`${fresh.length} untranslated text(s). Write them in English, or give both languages as { es, en }.`,
		);
	if (!options.prune && stale.length)
		console.error(
			`${stale.length} baseline entry(ies) no longer appear: run with --prune-baseline.`,
		);
	return 1;
}

if (
	process.argv[1] &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exitCode = 2;
	}
}
