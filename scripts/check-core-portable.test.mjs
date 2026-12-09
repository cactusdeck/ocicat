import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("./check-core-portable.mjs", import.meta.url),
);

function makeTree(files) {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-portable-"));
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), content);
	}
	return dir;
}

function check(files, expected, pattern) {
	const dir = makeTree(files);
	try {
		const r = spawnSync("node", [script, dir], { encoding: "utf8" });
		assert.equal(r.status, expected);
		if (pattern) assert.match(r.stderr, pattern);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("flags node:* imports in core", () => {
	check(
		{ "packages/core/src/a.ts": 'import fs from "node:fs";\n' },
		1,
		/packages\/core\/src\/a\.ts:1/,
	);
});

test("flags bare Node builtin imports in shared", () => {
	check(
		{ "packages/shared/src/a.ts": 'import { join } from "path";\n' },
		1,
		/a\.ts:1/,
	);
});

test("flags process.env", () => {
	check(
		{ "packages/core/src/a.ts": "export const x = process.env.X;\n" },
		1,
		/a\.ts:1/,
	);
});

test("flags Buffer", () => {
	check(
		{ "packages/core/src/a.ts": "export const x = Buffer.from('a');\n" },
		1,
		/a\.ts:1/,
	);
});

test("allows packages/core/src/testing", () => {
	check({ "packages/core/src/testing/a.ts": 'import fs from "node:fs";\n' }, 0);
});

test("passes on a clean tree", () => {
	check(
		{
			"packages/core/src/a.ts": "export const a = 1;\n",
			"packages/shared/src/b.ts": "export {};\n",
		},
		0,
	);
});
