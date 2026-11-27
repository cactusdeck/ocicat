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

// E3: the same budgets and suites on PostgreSQL, in a job of their own with a postgres:16
// (Debian) service. Every core and server test runs twice there: on PGlite (`test:pg`) and
// through postgres-js against the service (`test:postgres`). Both with --maxWorkers=50%: with
// the default workers `test:pg` took ~5.8 GB (one PGlite per test file and worker).
const postgresJob = workflow.slice(workflow.indexOf("\n  postgres:"));
const stepsOf = (job) => [...job.matchAll(/run: (.+?)\s*$/gm)].map((m) => m[1]);

test("the postgres job has a postgres:16 service and points the tests at it", () => {
	assert.ok(workflow.includes("\n  postgres:"), "no postgres job");
	assert.match(
		postgresJob,
		/services:\s*\n\s+postgres:\s*\n\s+image: postgres:16\s*$/m,
	);
	assert.match(
		postgresJob,
		/PULSO_TEST_PG_URL: postgres:\/\/\S+@localhost:5432\/postgres/,
	);
	assert.doesNotMatch(postgresJob, /image: postgres:16-alpine/);
});

test("the postgres job runs both suites twice, the e2e chain, check:perf and check:rss on PostgreSQL", () => {
	const runs = stepsOf(postgresJob);
	for (const pkg of ["@cactusdeck/pulso-core", "@cactusdeck/pulso-server"])
		for (const script of ["test:pg", "test:postgres"])
			assert.ok(
				runs.includes(`pnpm --filter ${pkg} ${script} --maxWorkers=50%`),
				`${pkg} ${script}`,
			);
	for (const step of [
		"pnpm e2e",
		"pnpm check:perf",
		"pnpm check:rss --postgres",
	])
		assert.ok(runs.includes(step), step);
	assert.match(postgresJob, /PULSO_E2E_DB: postgres\s*\n\s+run: pnpm e2e/);
	assert.match(
		postgresJob,
		/PULSO_PERF_DB: postgres\s*\n\s+run: pnpm check:perf/,
	);
});

// A bulk_update holds the single writer queue for its whole transaction, and on a real
// PostgreSQL each statement is a round trip: R1 (noticeMail.perf) runs there with its strict
// ceiling, not only on SQLite/PGlite (where `test:postgres` gives it the lax one).
test("the postgres job runs the bulk_update budget (R1) strictly against the service", () => {
	assert.match(
		postgresJob,
		/PULSO_PERF: "1"\s*\n\s+PULSO_TEST_DB: postgres\s*\n\s+run: pnpm --filter @cactusdeck\/pulso-core exec vitest run src\/services\/noticeMail\.perf\.test\.ts/,
	);
});

// E3-04b: undoing an agent's session of 300 events holds the same queue: its budget runs with
// `pnpm check:perf:core` (SQLite) and in that same strict step against the service.
test("the session undo budget runs in check:perf:core and strictly against the service", () => {
	const perfCore = JSON.parse(
		readFileSync(new URL("package.json", root), "utf8"),
	).scripts["check:perf:core"];
	assert.match(perfCore, /^PULSO_PERF=1 /);
	assert.ok(
		perfCore.includes("src/services/undoSession.perf.test.ts"),
		"check:perf:core",
	);
	assert.match(
		postgresJob,
		/PULSO_PERF: "1"\s*\n\s+PULSO_TEST_DB: postgres\s*\n\s+run: pnpm --filter @cactusdeck\/pulso-core exec vitest run [^\n]*src\/services\/undoSession\.perf\.test\.ts/,
	);
});

test("the ci job's e2e stays on SQLite (PostgreSQL is the postgres job's)", () => {
	assert.match(ciJob, /PULSO_E2E_DB: sqlite\s*\n\s+run: pnpm e2e/);
});

test("both PostgreSQL test scripts exist in core and server", () => {
	for (const dir of ["packages/core", "apps/server"]) {
		const own = JSON.parse(
			readFileSync(new URL(`${dir}/package.json`, root), "utf8"),
		).scripts;
		assert.equal(own["test:pg"], "PULSO_TEST_DB=pglite vitest run", dir);
		assert.equal(
			own["test:postgres"],
			"PULSO_TEST_DB=postgres vitest run",
			dir,
		);
	}
});
