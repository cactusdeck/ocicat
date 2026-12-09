// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the strings are source code under test.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inventory } from "./test-inventory.mjs";

const script = fileURLToPath(new URL("./test-inventory.mjs", import.meta.url));

function put(dir, files) {
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), content);
	}
}

function makeRepo(t, files) {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-inventory-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q"], { cwd: dir });
	put(dir, files);
	return dir;
}

const run = (dir, ...args) =>
	spawnSync("node", [script, ...args], { cwd: dir, encoding: "utf8" });

const BASE = `import { expect, it, test } from "vitest";
it("one", () => {
	expect(a).toBe("x");
	expect(b).not.toContain("y");
	screen.getByText("x");
});
test.each([[1], [2]])("row %s", (n) => expect(n).toBeGreaterThan(0));
`;

// Takes the inventory before and after an edit of `src/a.test.ts`.
function compare(t, edit, { renames, rename } = {}) {
	const dir = makeRepo(t, { "src/a.test.ts": BASE });
	const out = mkdtempSync(join(tmpdir(), "ocicat-inventory-out-"));
	t.after(() => rmSync(out, { recursive: true, force: true }));
	const before = join(out, "before.json");
	const after = join(out, "after.json");
	assert.equal(run(dir, "--out", before).status, 0);
	put(dir, { "src/a.test.ts": edit(BASE) });
	if (rename) renameSync(join(dir, "src/a.test.ts"), join(dir, rename));
	assert.equal(run(dir, "--root", dir, "--out", after).status, 0);
	const args = ["--compare", before, after];
	if (renames) {
		writeFileSync(join(out, "renames.json"), JSON.stringify(renames));
		args.push("--renames", join(out, "renames.json"));
	}
	return run(dir, ...args);
}

const swap = (from, to) => (source) => {
	assert.ok(source.includes(from), from);
	return source.replace(from, to);
};

test("a translated argument of the same kind passes", (t) => {
	const result = compare(t, swap('toBe("x")', 'toBe("y")'));
	assert.equal(result.status, 0, result.stderr);
});

const failures = [
	["another matcher", swap('toBe("x")', 'toContain("x")'), /matchers/],
	["a lost .not", swap(".not.toContain", ".toContain"), /matchers/],
	[
		"a regex instead of a string",
		swap('getByText("x")', "getByText(/x/)"),
		/stringArgs[\s\S]*regexArgs|regexArgs[\s\S]*stringArgs/,
	],
	["a deleted expect", swap('\texpect(a).toBe("x");\n', ""), /expects/],
	["a skipped test", swap('it("one"', 'it.skip("one"'), /skips/],
	["a todo option", swap('it("one", ', 'it("one", { todo: true }, '), /skips/],
	["a lost row of a table", swap("[[1], [2]]", "[[1]]"), /tests/],
	["another query", swap("getByText", "queryByText"), /queries/],
	[
		"an argument that is no longer written out",
		swap('toBe("x")', "toBe(x)"),
		/stringArgs/,
	],
	["an argument emptied", swap('toContain("y")', 'toContain("")'), /emptyArgs/],
	[
		"another number",
		swap("toBeGreaterThan(0)", "toBeGreaterThan(-1)"),
		/literalArgs/,
	],
	[
		"a looser query",
		swap('getByText("x")', 'getByText("x", { exact: false })'),
		/queries/,
	],
];

for (const [name, edit, field] of failures)
	test(`fails on ${name}`, (t) => {
		const result = compare(t, edit);
		assert.equal(result.status, 1, result.stdout);
		assert.match(result.stderr, /src\/a\.test\.ts/);
		assert.match(result.stderr, field);
	});

test("fails when rejects becomes resolves", (t) => {
	const source = (word) =>
		`it("a", async () => { await expect(p).${word}.toEqual(x); });\n`;
	const was = makeRepo(t, { "a.test.ts": source("rejects") });
	const now = makeRepo(t, { "a.test.ts": source("resolves") });
	assert.deepEqual(inventory(was)["a.test.ts"].matchers, {
		"rejects.toEqual": 1,
	});
	assert.deepEqual(inventory(now)["a.test.ts"].matchers, {
		"resolves.toEqual": 1,
	});
});

test("a renamed file passes only when the rename is given", (t) => {
	const same = (source) => source;
	const rename = "src/b.test.ts";
	const lost = compare(t, same, { rename });
	assert.equal(lost.status, 1);
	assert.match(lost.stderr, /src\/a\.test\.ts.*vanished/);
	const given = compare(t, same, {
		rename,
		renames: { "src/a.test.ts": rename },
	});
	assert.equal(given.status, 0, given.stderr);
});

test("what it records per file", (t) => {
	const dir = makeRepo(t, {
		"src/a.test.ts": BASE,
		"src/b.test.mjs": `import assert from "node:assert/strict";
test("two", { skip: !tool }, () => { assert.match(out, /ready/); assert.equal(code, 0, "exit"); });
describe.each(["a", "b", "c"])("%s", () => {});
`,
		"src/contract.ts": `export const contract = () => it("holds", () => expect(1).toBe(1));\n`,
		"src/plain.ts": "export const a = /x/.test(b);\n",
		"src/C.test.tsx": `it("jsx", async () => { render(<A label="x">{value}</A>); await screen.findByRole("button", { name: /go/ }); });\n`,
	});
	const found = inventory(dir);
	assert.deepEqual(Object.keys(found).sort(), [
		"src/C.test.tsx",
		"src/a.test.ts",
		"src/b.test.mjs",
		"src/contract.ts",
	]);
	assert.deepEqual(found["src/a.test.ts"], {
		tests: 3,
		suites: 0,
		expects: 3,
		matchers: { "not.toContain": 1, toBe: 1, toBeGreaterThan: 1 },
		stringArgs: 3,
		regexArgs: 0,
		emptyArgs: 0,
		anchors: 0,
		literalArgs: { 0: 1 },
		skips: 0,
		queries: { getByText: 1 },
	});
	const node = found["src/b.test.mjs"];
	assert.equal(node.tests, 1);
	assert.equal(node.suites, 3);
	assert.equal(node.skips, 1);
	assert.equal(node.expects, 2);
	assert.deepEqual(node.matchers, { "assert.equal": 1, "assert.match": 1 });
	assert.equal(node.regexArgs, 1);
	assert.deepEqual(found["src/C.test.tsx"].queries, { findByRole: 1 });
	assert.equal(found["src/C.test.tsx"].regexArgs, 1);
});

const report = (passed, total = 10, failed = 0, file = "/r/a.test.ts") => ({
	numTotalTests: total,
	numPassedTests: passed,
	numFailedTests: failed,
	numPendingTests: total - passed - failed,
	numTodoTests: 0,
	testResults: [
		{
			name: file,
			assertionResults: Array.from({ length: total }, (_, i) => ({
				status: i < passed ? "passed" : "skipped",
			})),
		},
	],
});

function totals(t, before, after, ...extra) {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-inventory-totals-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	put(dir, {
		"before.json": JSON.stringify(before),
		"after.json": JSON.stringify(after),
		"renames.json": JSON.stringify({ "a.test.ts": "b.test.ts" }),
	});
	return run(dir, "--totals", "before.json", "after.json", ...extra);
}

test("--totals: the same run passes", (t) => {
	assert.equal(totals(t, report(10), report(10)).status, 0);
});

test("--totals: one test less passing fails", (t) => {
	const result = totals(t, report(10), report(9));
	assert.equal(result.status, 1);
	assert.match(result.stderr, /numPassedTests/);
});

test("--totals: a failed test fails, even if it failed before", (t) => {
	const result = totals(t, report(9, 10, 1), report(9, 10, 1));
	assert.equal(result.status, 1);
	assert.match(result.stderr, /numFailedTests/);
});

test("--totals: a file that ran before is compared, by its rename", (t) => {
	const moved = report(10, 10, 0, "/r/b.test.ts");
	assert.equal(totals(t, report(10), moved).status, 1);
	assert.equal(
		totals(t, report(10), moved, "--renames", "renames.json").status,
		0,
	);
});
