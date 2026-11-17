import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Spec 10: the budgets are checked in CI, and a feature that breaks one does not go in. A budget
// script that no CI step runs guards nothing, so every `check:*` budget of package.json must be a
// step of the `ci` job.
const root = new URL("../", import.meta.url);
const scripts = Object.keys(
	JSON.parse(readFileSync(new URL("package.json", root), "utf8")).scripts,
);
const workflow = readFileSync(
	new URL(".github/workflows/ci.yml", root),
	"utf8",
);
const ciJob = workflow.slice(
	workflow.indexOf("\n  ci:"),
	workflow.indexOf("\n  docker:"),
);

const BUDGETS = ["check:bundle", "check:rss", "check:perf", "check:perf:core"];

test("every budget script of package.json exists", () => {
	for (const name of BUDGETS) assert.ok(scripts.includes(name), name);
});

test("the ci job runs every budget", () => {
	const runs = [...ciJob.matchAll(/run: pnpm ([\w:-]+)\s*$/gm)].map(
		(m) => m[1],
	);
	for (const name of BUDGETS) assert.ok(runs.includes(name), name);
});
