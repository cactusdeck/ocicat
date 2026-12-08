// Proves that translating tests changed no test: per file, how many tests,
// assertions, matchers, arguments and skips there are, never what they say.
// Usage:
//   node scripts/test-inventory.mjs [--root <dir>] --out <json>
//   node scripts/test-inventory.mjs --compare <before> <after> [--renames <json>]
//   node scripts/test-inventory.mjs --totals <vitest-before> <vitest-after> [--renames <json>]
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CODE_FILE,
	lex,
	listFiles,
	readSource,
	TEST_FILE,
} from "./check-spanish.mjs";

const TEST = new Set(["test", "it"]);
const SUITE = new Set(["describe", "suite"]);
// What may sit between `it` and its `(`; anything else (`test.step`) is no test.
const MODIFIERS = new Set(
	"skip todo only fails skipIf runIf concurrent sequential shuffle each for fixme slow fail serial parallel".split(
		" ",
	),
);
const SKIPS = new Set(
	"skip todo only fails skipIf runIf fixme fail".split(" "),
);
const OFF = new Set(["xit", "xtest", "xdescribe", "fit", "fdescribe"]);
const QUERY = /^(get|find|query)(All)?By[A-Z]|^locator$|^filter$/;
const MATCHER = /^to([A-Z]\w*)$/;
// What changes the meaning of the matcher that follows.
const CHAINED = new Set(["not", "rejects", "resolves"]);
// Matchers of vitest, testing-library and Playwright, wherever they are called.
const KNOWN_MATCHER =
	/^to(Be|Equal|StrictEqual|Throw|Match|Contain|Have|Satisfy|Pass)/;
const ASYMMETRIC =
	/^(any|anything|arrayContaining|objectContaining|stringContaining|stringMatching|closeTo)$/;

const is = (t, value) => t?.type === "punct" && t.value === value;
const isMember = (t) => is(t, ".") || is(t, "?.");
const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);

// One flat list per scope: JSX in place, each `${}` of a template apart.
function flatten(tokens, out = [], apart = []) {
	for (const t of tokens) {
		if (t.type === "comment") continue;
		if (t.type === "jsx") flatten(t.tokens, out, apart);
		else {
			out.push(t);
			for (const inner of t.expressions ?? []) {
				const list = [];
				apart.push(list);
				flatten(inner, list, apart);
			}
		}
	}
	return [out, ...apart];
}

// The index of the bracket that closes the one at `open`.
function closing(tokens, open) {
	let depth = 0;
	for (let i = open; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.type !== "punct") continue;
		if (OPEN.has(t.value)) depth++;
		else if (CLOSE.has(t.value) && --depth === 0) return i;
	}
	return tokens.length;
}

// Past `<…>` type arguments, to where a call would open.
function afterTypeArguments(tokens, i) {
	if (!is(tokens[i], "<")) return i;
	let depth = 0;
	for (let j = i; j < tokens.length; j++) {
		if (is(tokens[j], "<")) depth++;
		else if (is(tokens[j], ">") && --depth === 0) return j + 1;
		else if (is(tokens[j], ";")) break;
	}
	return i;
}

// The elements written at the top level of the array that opens at `open`.
function rows(tokens, open) {
	const end = closing(tokens, open);
	let depth = 0;
	let count = 0;
	let pending = false;
	for (let i = open + 1; i < end; i++) {
		const t = tokens[i];
		if (depth === 0 && is(t, ",")) {
			count += pending ? 1 : 0;
			pending = false;
			continue;
		}
		pending = true;
		if (t.type !== "punct") continue;
		if (OPEN.has(t.value)) depth++;
		else if (CLOSE.has(t.value)) depth--;
	}
	return count + (pending ? 1 : 0);
}

const bump = (map, key) => {
	map[key] = (map[key] ?? 0) + 1;
};

const sorted = (map) =>
	Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1)));

// What a translation never changes: `toHaveLength(2)`, `toBe(false)`.
const WORD_LITERALS = new Set(["true", "false", "null", "undefined"]);

// The literals written in the call that opens at `open`: how many strings and
// regular expressions, and which numbers, booleans and nulls.
function countArguments(tokens, open, record, seen) {
	const end = closing(tokens, open);
	for (let i = open + 1; i < end; i++) {
		const t = tokens[i];
		if (seen.has(t)) continue;
		seen.add(t);
		if (t.type === "string" || t.type === "template") {
			record.stringArgs++;
			if (t.value === "") record.emptyArgs++;
		} else if (t.type === "regex") {
			record.regexArgs++;
			const body = t.value.slice(1, t.value.lastIndexOf("/"));
			if (body.startsWith("^")) record.anchors++;
			if (/(?<!\\)\$$/.test(body)) record.anchors++;
		} else if (t.type === "ident" && t.value === "RegExp") record.regexArgs++;
		else if (t.type === "number") bump(record.literalArgs, t.value);
		else if (t.type === "ident" && WORD_LITERALS.has(t.value))
			bump(record.literalArgs, t.value);
	}
}

// `it.skip(…)`, `test.each(table)(…)`, `test.describe.only(…)`.
function testCall(tokens, at, record) {
	const names = [tokens[at].value];
	let i = at + 1;
	while (isMember(tokens[i]) && tokens[i + 1]?.type === "ident") {
		names.push(tokens[i + 1].value);
		i += 2;
	}
	const head = names[0] === "test" && names[1] === "describe" ? 2 : 1;
	const modifiers = names.slice(head);
	if (!modifiers.every((name) => MODIFIERS.has(name))) return;
	i = afterTypeArguments(tokens, i);
	const tabled = modifiers.includes("each") || modifiers.includes("for");
	const conditional =
		modifiers.includes("skipIf") || modifiers.includes("runIf");
	if (!is(tokens[i], "(") && tokens[i]?.type !== "template") return;
	record.skips += modifiers.filter((name) => SKIPS.has(name)).length;
	let table = 1;
	if (tabled || conditional) {
		if (tabled && is(tokens[i + 1], "[")) table = rows(tokens, i + 1);
		else if (tokens[i].type === "template")
			table = tokens[i].value.trim().split("\n").length - 1;
		i = tokens[i].type === "template" ? i + 1 : closing(tokens, i) + 1;
		if (!is(tokens[i], "(")) return;
	}
	if (head === 2 || SUITE.has(names[0])) {
		if (tabled) record.suites += table;
	} else record.tests += table;
	// node:test says it in an option: `test("…", { skip: reason }, fn)`.
	const end = closing(tokens, i);
	let depth = 0;
	for (let j = i + 1; j < end; j++) {
		const t = tokens[j];
		if (t.type === "punct" && OPEN.has(t.value)) depth++;
		else if (t.type === "punct" && CLOSE.has(t.value)) depth--;
		else if (
			depth === 1 &&
			["skip", "todo", "only"].includes(t.value) &&
			(is(tokens[j - 1], "{") || is(tokens[j - 1], ",")) &&
			(is(tokens[j + 1], ":") ||
				is(tokens[j + 1], ",") ||
				is(tokens[j + 1], "}"))
		)
			record.skips++;
	}
}

function scanTokens(tokens, record) {
	const seen = new Set();
	const call = (i) => {
		const open = afterTypeArguments(tokens, i + 1);
		return is(tokens[open], "(") ? open : -1;
	};
	tokens.forEach((t, i) => {
		// `exact: false` loosens a query that otherwise reads the same.
		if (
			t.type === "ident" &&
			t.value === "exact" &&
			is(tokens[i + 1], ":") &&
			tokens[i + 2]?.value === "false"
		)
			bump(record.queries, "exact:false");
		if (t.type !== "ident") return;
		const member = isMember(tokens[i - 1]);
		const name = t.value;
		if (!member && (TEST.has(name) || SUITE.has(name)))
			testCall(tokens, i, record);
		if (!member && OFF.has(name) && call(i) >= 0) record.skips++;
		// `t.skip()` of node:test.
		if (!member && name === "t" && isMember(tokens[i + 1])) {
			if (SKIPS.has(tokens[i + 2]?.value) && call(i + 2) >= 0) record.skips++;
		}
		if (!member && (name === "expect" || name === "assert")) {
			let j = i;
			const names = [name];
			while (isMember(tokens[j + 1]) && tokens[j + 2]?.type === "ident") {
				names.push(tokens[j + 2].value);
				j += 2;
			}
			const open = call(j);
			if (open < 0) return;
			if (name === "assert") {
				record.expects++;
				bump(record.matchers, names.join("."));
				countArguments(tokens, open, record, seen);
			} else if (ASYMMETRIC.test(names.at(-1))) {
				bump(record.matchers, names.join("."));
				countArguments(tokens, open, record, seen);
			} else {
				record.expects++;
				if (names.length > 1) bump(record.matchers, names.join("."));
			}
			return;
		}
		if (!member) {
			if (QUERY.test(name) && name !== "filter" && name !== "locator") {
				const open = call(i);
				if (open >= 0) {
					bump(record.queries, name);
					countArguments(tokens, open, record, seen);
				}
			}
			return;
		}
		const open = call(i);
		if (open < 0) return;
		if (MATCHER.test(name)) {
			if (!KNOWN_MATCHER.test(name) && !fromExpect(tokens, i)) return;
			// `expect(a).resolves.not.toBe(…)`: the whole chain names the matcher.
			const chain = [name];
			for (let j = i - 2; tokens[j]?.type === "ident"; j -= 2) {
				if (CHAINED.has(tokens[j].value)) chain.unshift(tokens[j].value);
				if (!isMember(tokens[j - 1])) break;
			}
			bump(record.matchers, chain.join("."));
			countArguments(tokens, open, record, seen);
		} else if (QUERY.test(name)) {
			const before = record.stringArgs + record.regexArgs;
			// `.filter(…)` of a list is no query; of a locator it names a text.
			if (name === "filter" && !hasKey(tokens, open, /^has(Not)?(Text)?$/))
				return;
			countArguments(tokens, open, record, seen);
			if (
				(name !== "filter" && name !== "locator") ||
				record.stringArgs + record.regexArgs > before
			)
				bump(record.queries, name);
		}
	});
}

const hasKey = (tokens, open, key) =>
	tokens
		.slice(open, closing(tokens, open))
		.some((t, i, list) => key.test(t.value) && is(list[i + 1], ":"));

// Whether the chain a matcher hangs from starts at `expect(…)`.
function fromExpect(tokens, at) {
	let i = at - 1;
	while (isMember(tokens[i])) {
		i--;
		if (is(tokens[i], ")")) {
			let depth = 0;
			for (; i >= 0; i--) {
				if (is(tokens[i], ")")) depth++;
				else if (is(tokens[i], "(") && --depth === 0) break;
			}
			i--;
		}
		if (tokens[i]?.value === "expect") return true;
		i--;
	}
	return false;
}

function measure(path, source) {
	const record = {
		tests: 0,
		suites: 0,
		expects: 0,
		matchers: {},
		stringArgs: 0,
		regexArgs: 0,
		emptyArgs: 0,
		anchors: 0,
		literalArgs: {},
		skips: 0,
		queries: {},
	};
	let tokens;
	try {
		tokens = lex(source, { jsx: /\.(tsx|jsx)$/.test(path) });
	} catch (error) {
		throw new SyntaxError(`${path}: ${error.message}`);
	}
	for (const list of flatten(tokens)) scanTokens(list, record);
	record.matchers = sorted(record.matchers);
	record.queries = sorted(record.queries);
	record.literalArgs = sorted(record.literalArgs);
	return record;
}

/** What each test file (and test helper) of the repository under `root` holds. */
export function inventory(root) {
	const files = {};
	for (const path of listFiles(root).sort()) {
		if (!CODE_FILE.test(path)) continue;
		const source = readSource(root, path);
		if (source === null) continue;
		const record = measure(path, source);
		const holds = record.tests + record.suites + record.expects;
		if (TEST_FILE.test(path) || holds > 0) files[path] = record;
	}
	return files;
}

const show = (value) => JSON.stringify(value);

/** One line per file and field that differs. */
export function differences(before, after, renames = {}) {
	const lines = [];
	const seen = new Set();
	for (const [path, was] of Object.entries(before)) {
		const now = renames[path] ?? path;
		if (!after[now]) {
			lines.push(`${path}: the file vanished (give a rename with --renames)`);
			continue;
		}
		seen.add(now);
		for (const field of Object.keys(was))
			if (show(was[field]) !== show(after[now][field]))
				lines.push(
					`${now}: ${field} ${show(was[field])} -> ${show(after[now][field])}`,
				);
	}
	for (const path of Object.keys(after))
		if (!seen.has(path))
			lines.push(`${path}: a file that was not there before`);
	return lines;
}

const TOTALS = [
	"numTotalTests",
	"numPassedTests",
	"numPendingTests",
	"numTodoTests",
];

// The statuses of each file of a vitest JSON report.
function perFile(report) {
	const files = new Map();
	for (const result of report.testResults ?? []) {
		const statuses = {};
		for (const { status } of result.assertionResults) bump(statuses, status);
		files.set(result.name, show(sorted(statuses)));
	}
	return files;
}

/** One line per total, and per file, that differs between two vitest reports. */
export function totalDifferences(before, after, renames = {}) {
	const lines = [];
	for (const key of TOTALS)
		if (before[key] !== after[key])
			lines.push(`${key}: ${before[key]} -> ${after[key]}`);
	if (after.numFailedTests !== 0)
		lines.push(`numFailedTests: ${after.numFailedTests}, expected 0`);
	const now = perFile(after);
	for (const [name, statuses] of perFile(before)) {
		// Report names are absolute; renames are relative to the repository.
		const move = Object.entries(renames).find(([old]) =>
			name.endsWith(`/${old}`),
		);
		const next = move ? `${name.slice(0, -move[0].length)}${move[1]}` : name;
		if (now.get(next) !== statuses)
			lines.push(`${next}: ${statuses} -> ${now.get(next) ?? "did not run"}`);
	}
	return lines;
}

const json = (file) => JSON.parse(readFileSync(file, "utf8"));

function main(argv) {
	const options = { root: "." };
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i];
		const values = flag === "--compare" || flag === "--totals" ? 2 : 1;
		const given = argv.slice(i + 1, i + 1 + values);
		if (
			!["--root", "--out", "--compare", "--totals", "--renames"].includes(
				flag,
			) ||
			given.length < values
		)
			throw new Error(`unknown or incomplete argument: ${flag}`);
		options[flag.slice(2)] = values === 1 ? given[0] : given;
		i += values;
	}
	if (options.out) {
		const files = inventory(resolve(options.root));
		writeFileSync(options.out, `${JSON.stringify(files, null, "\t")}\n`);
		console.log(`${Object.keys(files).length} files recorded.`);
		return 0;
	}
	const pair = options.compare ?? options.totals;
	if (!pair) throw new Error("give --out, --compare or --totals");
	const renames = options.renames ? json(options.renames) : {};
	const [before, after] = pair.map(json);
	if (options.compare && Object.keys(before).length === 0)
		throw new Error(`${pair[0]} records no file`);
	const lines = options.compare
		? differences(before, after, renames)
		: totalDifferences(before, after, renames);
	for (const line of lines) console.error(line);
	if (lines.length === 0)
		console.log(
			options.compare
				? `Identical: ${Object.keys(before).length} files.`
				: `Same totals: ${after.numPassedTests} of ${after.numTotalTests} passed.`,
		);
	return lines.length ? 1 : 0;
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
