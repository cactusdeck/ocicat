import { normalizeSearch } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { taskAssignees, taskLabels, tasks } from "../db/schema";
import {
	seedLabel,
	seedMembership,
	seedProject,
	seedUser,
} from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { countTasks, searchTasks } from "./taskSearch";

const PROJECTS = 5;
const PER_PROJECT = 1000;
const RUNS = 5;
const TARGET_MS = 80;
const ASSERT_MS = 200;

const chunks = <T>(items: T[], size: number): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

const median = (xs: number[]) =>
	[...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 0;

const day = (n: number) => {
	const d = new Date(Date.UTC(2026, 9, 1 + n));
	return d.toISOString().slice(0, 10);
};

describe("task search performance (5.000 tasks, 5 projects)", () => {
	it("each representative query takes under the limit (median of 5)", async () => {
		const { ctx, ana, ws, project, status } = await setupTasks();
		const people: { id: string }[] = [ana];
		for (let i = 0; i < 3; i++) {
			const u = await seedUser(ctx, { name: `P${i}` });
			await seedMembership(ctx, { workspaceId: ws.id, userId: u.id });
			people.push(u);
		}
		const labelRows: { id: string }[] = [];
		for (let i = 0; i < 5; i++)
			labelRows.push(
				await seedLabel(ctx, { workspaceId: ws.id, name: `l${i}` }),
			);
		const projectIds = [project.id];
		const statusIds = new Map<string, string[]>([
			[project.id, ["Por hacer", "En curso", "Hecho"].map((n) => status(n).id)],
		]);
		for (let p = 1; p < PROJECTS; p++) {
			const s = await seedProject(ctx, { workspaceId: ws.id, key: `PRJ${p}` });
			projectIds.push(s.project.id);
			statusIds.set(
				s.project.id,
				s.statuses.slice(0, 3).map((x) => x.id),
			);
		}
		const taskRows: (typeof tasks.$inferInsert)[] = [];
		const assigneeRows: (typeof taskAssignees.$inferInsert)[] = [];
		const labelLinks: (typeof taskLabels.$inferInsert)[] = [];
		let n = 0;
		for (const projectId of projectIds) {
			for (let i = 1; i <= PER_PROJECT; i++, n++) {
				const id = `perf-${n}`;
				const sts = statusIds.get(projectId) ?? [];
				const k = i % 3;
				const title = `Tarea ${n} ${["login", "informe", "pago", "correo"][n % 4]}`;
				taskRows.push({
					id,
					projectId,
					number: i,
					title,
					searchText: normalizeSearch(title),
					statusId: sts[k] ?? "",
					priority:
						["urgent", "high", "medium", "low", "none"][n % 5] ?? "none",
					dueDate: n % 4 === 0 ? null : day(n % 90),
					rank: `a${String(i).padStart(6, "0")}`,
					createdAt: 1_000 + n,
					updatedAt: 1_000_000 - ((n * 7919) % 100_000),
					completedAt: k === 2 ? 5 : null,
				});
				if (n % 4 !== 3)
					assigneeRows.push({
						taskId: id,
						userId: people[n % 4]?.id ?? ana.id,
						createdAt: 1,
					});
				if (n % 7 < 5)
					labelLinks.push({ taskId: id, labelId: labelRows[n % 7]?.id ?? "" });
			}
		}
		for (const part of chunks(taskRows, 400))
			await ctx.db.insert(tasks).values(part);
		for (const part of chunks(assigneeRows, 2000))
			await ctx.db.insert(taskAssignees).values(part);
		for (const part of chunks(labelLinks, 2000))
			await ctx.db.insert(taskLabels).values(part);

		const actor = as(ana.id);
		const base = {
			workspaceId: ws.id,
			today: "2026-11-13",
			limit: 50,
		};
		const cond = (
			field: "status" | "label" | "due" | "assignee",
			values: string[],
		) => ({
			field,
			op: "is" as const,
			values,
		});
		const firstColumn = statusIds.get(project.id)?.[0] ?? "";
		const cases: [string, () => Promise<unknown>][] = [
			[
				"board column (status, by rank)",
				() =>
					searchTasks(ctx, actor, {
						...base,
						projectId: project.id,
						filter: { conditions: [cond("status", [firstColumn])] },
						sort: { field: "rank", dir: "asc" },
					}),
			],
			[
				"overdue (workspace, by dueDate)",
				() =>
					searchTasks(ctx, actor, {
						...base,
						filter: { conditions: [cond("due", ["overdue"])] },
						sort: { field: "dueDate", dir: "asc" },
					}),
			],
			[
				"my tasks (workspace, by updatedAt)",
				() =>
					searchTasks(ctx, actor, {
						...base,
						filter: { conditions: [cond("assignee", ["me"])] },
						sort: { field: "updatedAt", dir: "desc" },
					}),
			],
			[
				"text",
				() =>
					searchTasks(ctx, actor, {
						...base,
						filter: { conditions: [], q: "informe" },
						sort: { field: "updatedAt", dir: "desc" },
					}),
			],
			[
				"label",
				() =>
					searchTasks(ctx, actor, {
						...base,
						filter: { conditions: [cond("label", [labelRows[1]?.id ?? ""])] },
						sort: { field: "createdAt", dir: "desc" },
					}),
			],
			[
				"count by assignee",
				() =>
					countTasks(ctx, actor, {
						workspaceId: ws.id,
						today: "2026-11-13",
						filter: { conditions: [] },
						groupBy: "assignee",
					}),
			],
		];
		const medians: string[] = [];
		for (const [name, run] of cases) {
			await run(); // warm up
			const times: number[] = [];
			for (let i = 0; i < RUNS; i++) {
				const t0 = performance.now();
				await run();
				times.push(performance.now() - t0);
			}
			const m = median(times);
			medians.push(`${name}: ${m.toFixed(1)} ms`);
			expect(m, name).toBeLessThan(ASSERT_MS);
		}
		const env = (globalThis as { process?: { env?: Record<string, string> } })
			.process?.env;
		if (env?.PULSO_PERF_LOG)
			console.info(`PERF (target ${TARGET_MS} ms)\n${medians.join("\n")}`);
	}, 120_000);
});
