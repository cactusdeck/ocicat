import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("./check-no-private.mjs", import.meta.url),
);

function makeRepo(files) {
	const dir = mkdtempSync(join(tmpdir(), "pulso-private-"));
	execFileSync("git", ["init", "-q"], { cwd: dir });
	for (const [name, content] of Object.entries(files))
		writeFileSync(join(dir, name), content);
	execFileSync("git", ["add", "."], { cwd: dir });
	return dir;
}

const run = (dir) => spawnSync("node", [script, dir], { encoding: "utf8" });

test("fails and names file and line when a forbidden reference is tracked", () => {
	const dir = makeRepo({
		"a.ts": 'const ok = 1;\nimport x from "@cactusdeck/pulso-pro";\n',
	});
	try {
		const r = run(dir);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /a\.ts:2/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("matching is case-insensitive", () => {
	const dir = makeRepo({ "b.md": "uses NeXoRa\n" });
	try {
		assert.equal(run(dir).status, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("passes on a clean tree", () => {
	const dir = makeRepo({ "a.ts": "export const a = 1;\n" });
	try {
		assert.equal(run(dir).status, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ignores pnpm-lock.yaml", () => {
	const dir = makeRepo({ "pnpm-lock.yaml": "sumak\n" });
	try {
		assert.equal(run(dir).status, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
