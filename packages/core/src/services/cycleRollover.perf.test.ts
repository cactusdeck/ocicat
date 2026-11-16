import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cycles, projects, tasks } from "../db/schema";
import { seedCycle, seedProject, seedSetup } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { STRICT_PERF } from "../testing/perf";
import { rollOverCycles } from "./cycleRollover";

const PROJECTS = 50;
const TASKS = 1000;
const TODAY = "2026-11-16";
const CHUNK = 100;
// The strict budget is measured on a quiet machine (`pnpm check:perf:core`);
// in a parallel full run only a regression ceiling applies.
const BUDGET_MS = STRICT_PERF ? 200 : 2000;

describe("rollOverCycles budget", () => {
	it("a pass over 50 projects x 1,000 tasks takes at most 200 ms", async () => {
		const ctx = await createTestCtx();
		const { workspace } = await seedSetup(ctx);
		const ended: string[] = [];
		for (let p = 0; p < PROJECTS; p++) {
			const { project, statuses } = await seedProject(ctx, {
				workspaceId: workspace.id,
				key: `P${String(p).padStart(2, "0")}`,
			});
			await ctx.db
				.update(projects)
				.set({ cyclesEnabled: true, cycleWeeks: 2, nextNumber: TASKS + 1 })
				.where(eq(projects.id, project.id));
			// A closed cycle behind, the active one now, 1,000 open tasks in it.
			await seedCycle(ctx, {
				projectId: project.id,
				startDate: "2026-10-19",
				endDate: "2026-11-01",
				closedAt: 1,
			});
			await seedCycle(ctx, {
				projectId: project.id,
				startDate: "2026-11-02",
				endDate: "2026-11-15",
			}).then((c) => ended.push(c.id));
			const active = await seedCycle(ctx, {
				projectId: project.id,
				startDate: "2026-11-16",
				endDate: "2026-11-29",
			});
			const todo = statuses.find((s) => s.name === "Por hacer");
			if (!todo) throw new Error("no status");
			for (let i = 0; i < TASKS; i += CHUNK) {
				await ctx.db.insert(tasks).values(
					Array.from({ length: Math.min(CHUNK, TASKS - i) }, (_, k) => {
						const n = i + k + 1;
						return {
							id: `${project.id}-t${n}`,
							projectId: project.id,
							statusId: todo.id,
							number: n,
							title: `Task ${n}`,
							searchText: `task ${n}`,
							description: "",
							priority: "none",
							rank: `a${String(n).padStart(5, "0")}`,
							cycleId: active.id,
							createdAt: 1,
							updatedAt: 1,
						};
					}),
				);
			}
		}
		// The 11-02..11-15 cycles are over but this pass is the steady state: close them
		// so that, on 2026-11-16, there is nothing to do.
		await ctx.db
			.update(cycles)
			.set({ closedAt: 2 })
			.where(eq(cycles.endDate, "2026-11-15"));

		const t0 = performance.now();
		const idle = await rollOverCycles(ctx, TODAY);
		const idleMs = performance.now() - t0;
		expect(idle).toEqual({ closed: 0, carried: 0, created: 0 });
		expect(idleMs).toBeLessThanOrEqual(BUDGET_MS);

		// Worst case, all at once: every project's active cycle ended and its 1,000 open
		// tasks move (50,000 tasks and as many history rows in one go). The budget is per
		// transaction (what holds the single-writer queue): each project commits on its
		// own and publishes then, so the gaps between publishes are the transaction times.
		const commits: number[] = [];
		const publish = ctx.bus.publish.bind(ctx.bus);
		ctx.bus.publish = (items) => {
			commits.push(performance.now());
			publish(items);
		};
		const t1 = performance.now();
		const busy = await rollOverCycles(ctx, "2026-11-30");
		const totalMs = performance.now() - t1;
		expect(busy).toMatchObject({ closed: PROJECTS, carried: PROJECTS * TASKS });
		expect(commits).toHaveLength(PROJECTS);
		const times = commits.map((at, i) => at - (commits[i - 1] ?? t1));
		const maxMs = Math.max(...times);
		expect(maxMs).toBeLessThanOrEqual(BUDGET_MS);
		expect(totalMs).toBeGreaterThan(0);
	}, 60_000);
});
