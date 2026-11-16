import { normalizeSearch } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projects, taskEvents, tasks } from "../db/schema";
import { setupTasks } from "../testing/taskFixtures";
import { toTaskSummaries } from "./taskReads";

/**
 * Final wave M13: the "edited by an agent" mark adds two grouped reads per 500
 * tasks over `(task_id, created_at)`. Measured on a board of 1,000 tasks with
 * 10 history events each (a third of them via MCP); the board budget is < 1 s.
 * Measured 2026-11-15: median 15–17 ms on this machine (see final-fix-report.md).
 */
const TASKS = 1000;
const EVENTS_PER_TASK = 10;
const RUNS = 5;
const BUDGET_MS = 1000;

const median = (xs: number[]) =>
	[...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 0;

describe("editedByAgent on a 1,000-task board", () => {
	it("the summaries of the whole board stay well inside the 1 s budget", async () => {
		const { ctx, ana, project, status } = await setupTasks();
		const taskRows: (typeof tasks.$inferInsert)[] = [];
		const events: (typeof taskEvents.$inferInsert)[] = [];
		for (let i = 1; i <= TASKS; i++) {
			const id = `m13-${i}`;
			const title = `Tarea ${i}`;
			taskRows.push({
				id,
				projectId: project.id,
				number: i,
				title,
				searchText: normalizeSearch(title),
				statusId: status("Por hacer").id,
				priority: "none",
				rank: `a${String(i).padStart(6, "0")}`,
				createdBy: ana.id,
				createdAt: 1,
				updatedAt: 1,
			});
			for (let e = 0; e < EVENTS_PER_TASK; e++)
				events.push({
					id: `${id}-e${e}`,
					taskId: id,
					actorId: ana.id,
					// Every third task was last touched by an agent; others had agent edits earlier.
					via:
						e === EVENTS_PER_TASK - 1
							? i % 3 === 0
								? "mcp"
								: "web"
							: e % 3 === 0
								? "mcp"
								: "web",
					kind: "title",
					data: "{}",
					createdAt: 1_000 + e,
				});
		}
		for (let i = 0; i < taskRows.length; i += 200)
			await ctx.db.insert(tasks).values(taskRows.slice(i, i + 200));
		for (let i = 0; i < events.length; i += 500)
			await ctx.db.insert(taskEvents).values(events.slice(i, i + 500));
		const rows = await ctx.db
			.select()
			.from(tasks)
			.where(eq(tasks.projectId, project.id));
		const [row] = await ctx.db
			.select()
			.from(projects)
			.where(eq(projects.id, project.id));
		if (!row) throw new Error("no project");
		const times: number[] = [];
		let marked = 0;
		for (let r = 0; r < RUNS; r++) {
			const t0 = performance.now();
			const out = await toTaskSummaries(ctx.db, rows, row, true);
			times.push(performance.now() - t0);
			marked = out.filter((s) => s.editedByAgent).length;
		}
		expect(rows).toHaveLength(TASKS);
		expect(marked).toBe(Math.floor(TASKS / 3));
		expect(median(times)).toBeLessThan(BUDGET_MS);
	});
});
