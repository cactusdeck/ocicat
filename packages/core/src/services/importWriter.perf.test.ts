import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dialectOf } from "../db/dialect";
import { comments, importJobs, tasks } from "../db/schema";
import { expectDefined, seedSetup } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { byteStream, jiraCsv } from "../testing/importFixtures";
import { STRICT_PERF } from "../testing/perf";
import { countQueries } from "../testing/queryCount";
import { as } from "../testing/taskFixtures";
import {
	getImport,
	loadImportBundle,
	readImportFile,
	startImport,
	uploadImport,
} from "./imports";
import { importChunkSizes, runImportChunk } from "./importWriter";

const TASKS = 10_000;
const COMMENTS = 3;
// Spec 10 asks that nobody waits more than ~100 ms behind an import; the CI
// budget is 150 ms per piece (one transaction each). The strict budget is
// measured on a quiet machine (`pnpm check:perf:core`); in a parallel full
// run only a regression ceiling applies.
const BUDGET_MS = STRICT_PERF ? 150 : 2000;
const QUERIES_MAX = 20;

describe("import writer budget", () => {
	it("10,000 tasks with 30,000 comments: every piece within budget, a constant number of queries", async () => {
		const ctx = await createTestCtx();
		const { user, workspace } = await seedSetup(ctx);
		const admin = as(user.id);
		const job = await uploadImport(
			ctx,
			admin,
			workspace.id,
			{ source: "jira", fileName: "grande.csv" },
			byteStream(jiraCsv({ tasks: TASKS, comments: COMMENTS })),
		);
		await readImportFile(ctx, job.id);
		const preview = expectDefined(
			(await getImport(ctx, admin, job.id)).preview,
		);
		await startImport(ctx, admin, job.id, {
			projects: preview.projects.map(({ externalId, key, name }) => ({
				externalId,
				key,
				name,
			})),
			statuses: [],
			people: [],
		});
		const bundle = await loadImportBundle(ctx, job.id);

		const times: number[] = [];
		const queries: number[] = [];
		for (;;) {
			const t0 = performance.now();
			const { result, queries: n } = await countQueries(
				ctx,
				() => runImportChunk(ctx, job.id, bundle),
				{ transactions: true },
			);
			times.push(performance.now() - t0);
			queries.push(n);
			if (result === "done") break;
		}

		expect(await ctx.db.select({ id: tasks.id }).from(tasks)).toHaveLength(
			TASKS,
		);
		expect(
			await ctx.db.select({ id: comments.id }).from(comments),
		).toHaveLength(TASKS * COMMENTS);
		const [row] = await ctx.db
			.select({ state: importJobs.state })
			.from(importJobs)
			.where(eq(importJobs.id, job.id));
		expect(row?.state).toBe("done");

		const slowest = Math.max(...times);
		const median = [...times].sort((a, b) => a - b)[
			Math.floor(times.length / 2)
		];
		console.log(
			`import writer: ${times.length} pieces, ${(times.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s in all, slowest ${slowest.toFixed(1)} ms, median ${median?.toFixed(1)} ms, queries per piece ${Math.min(...queries)}–${Math.max(...queries)}`,
		);
		expect(times).toHaveLength(
			TASKS / importChunkSizes(dialectOf(ctx.db)).tasks,
		);
		expect(slowest).toBeLessThanOrEqual(BUDGET_MS);
		// The same work per piece costs the same queries: nothing grows with the import.
		expect(Math.max(...queries)).toBeLessThanOrEqual(QUERIES_MAX);
		expect(new Set(queries.slice(1)).size).toBe(1);
	}, 180_000);
});
