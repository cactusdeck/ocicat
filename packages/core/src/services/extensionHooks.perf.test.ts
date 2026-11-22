import {
	generateNKeysBetween,
	normalizeSearch,
} from "@cactusdeck/pulso-shared";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx";
import { execRaw, rowsRaw } from "../db/dialect";
import { projects, tasks } from "../db/schema";
import type { TaskEventsHookArgs } from "../extensions";
import { expectDefined } from "../testing/fixtures";
import { STRICT_PERF } from "../testing/perf";
import { as, setupTasks } from "../testing/taskFixtures";
import { moveTask, updateTasks } from "./tasks";

/**
 * C21 (E3 · plan 02): the budgets with an extension listening. The listener
 * writes one row per history event into a table of its own (created here,
 * as an extension's migration would), in one statement per call, inside the
 * transaction. Measured: moving a task in a project of 1,000 (p95 < 100 ms
 * under `PULSO_PERF=1`) and R1's bulk change of 200 tasks (two calls of 100)
 * within R1's own ceiling (`noticeMail.perf.test.ts`).
 */
const TASKS = 1000;
const MOVES = 60;
const MOVE_P95_MS = STRICT_PERF ? 100 : 1000;
const BULK = 200;
const BATCH = 100;
// R1's regression ceiling (noticeMail.perf.test.ts).
const BUDGET_MS = STRICT_PERF ? 5000 : 20000;

const TABLE = "ext_perf_audit";

/** The extension's listener: one row per event, one insert per call. */
const audit = async ({ ctx, tx, entries }: TaskEventsHookArgs) => {
	const rows = entries.flatMap((e) =>
		e.events.map(
			(ev) => sql`(${ctx.newId()}, ${e.taskId}, ${ev.kind}, ${ctx.now()})`,
		),
	);
	if (rows.length > 0)
		await execRaw(
			tx,
			sql`insert into ${sql.identifier(TABLE)} (id, task_id, kind, at) values ${sql.join(rows, sql`, `)}`,
		);
};

async function auditTable(ctx: Ctx): Promise<() => Promise<void>> {
	await execRaw(
		ctx.db,
		sql`create table if not exists ${sql.identifier(TABLE)} (id text primary key, task_id text not null, kind text not null, at bigint not null)`,
	);
	// A pooled PostgreSQL outlives the test: leave nothing behind.
	return () => execRaw(ctx.db, sql`drop table ${sql.identifier(TABLE)}`);
}

async function auditCount(ctx: Ctx): Promise<number> {
	const [row] = await rowsRaw<{ n: number | string }>(
		ctx.db,
		sql`select count(*) as n from ${sql.identifier(TABLE)}`,
	);
	return Number(row?.n ?? 0);
}

async function withTasks(n: number) {
	const s = await setupTasks();
	const ranks = generateNKeysBetween(null, null, n);
	const ids = Array.from({ length: n }, (_, i) => `perf-${i + 1}`);
	for (let i = 0; i < n; i += 250)
		await s.ctx.db.insert(tasks).values(
			ids.slice(i, i + 250).map((id, j) => {
				const title = `Tarea ${i + j + 1}`;
				return {
					id,
					projectId: s.project.id,
					number: i + j + 1,
					title,
					searchText: normalizeSearch(title),
					statusId: s.status("Por hacer").id,
					priority: "none",
					rank: expectDefined(ranks[i + j]),
					createdBy: s.ana.id,
					createdAt: 1,
					updatedAt: 1,
				};
			}),
		);
	await s.ctx.db
		.update(projects)
		.set({ nextNumber: n + 1 })
		.where(eq(projects.id, s.project.id));
	return { ...s, ids };
}

const p95 = (xs: number[]) =>
	[...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1] ?? 0;

describe("budgets with an extension listening to task history", () => {
	it("moving a task in a project of 1,000 stays under 100 ms (p95)", async () => {
		const s = await withTasks(TASKS);
		const drop = await auditTable(s.ctx);
		try {
			s.ctx.hooks.taskEvents = [audit];
			// Each move changes the status of a different task: one event each.
			const started = s.status("En curso").id;
			const times: number[] = [];
			for (let i = 0; i < MOVES; i++) {
				const t0 = performance.now();
				await moveTask(
					s.ctx,
					as(s.ana.id),
					expectDefined(s.ids[(i * 17) % TASKS]),
					{ statusId: started, atStart: true },
				);
				times.push(performance.now() - t0);
			}
			expect(await auditCount(s.ctx)).toBe(MOVES);
			if (STRICT_PERF)
				console.info(
					`moveTask with a listener, ${TASKS} tasks: p95 ${p95(times).toFixed(1)} ms over ${MOVES} moves`,
				);
			expect(p95(times)).toBeLessThan(MOVE_P95_MS);
		} finally {
			await drop();
		}
	}, 120_000);

	it("R1's bulk change of 200 tasks stays within R1's ceiling", async () => {
		const measure = async (listening: boolean) => {
			const s = await withTasks(BULK);
			s.ctx.mailer = null;
			const drop = await auditTable(s.ctx);
			try {
				if (listening) s.ctx.hooks.taskEvents = [audit];
				const patch = {
					addAssigneeIds: [s.bob.id],
					statusId: s.status("Hecho").id,
				};
				const t0 = performance.now();
				for (let i = 0; i < BULK; i += BATCH)
					await updateTasks(
						s.ctx,
						as(s.ana.id),
						s.ids.slice(i, i + BATCH),
						patch,
					);
				const ms = performance.now() - t0;
				return { ms, rows: await auditCount(s.ctx) };
			} finally {
				await drop();
			}
		};
		const off = await measure(false);
		const on = await measure(true);
		expect(off.rows).toBe(0);
		// Each task: assigned and moved.
		expect(on.rows).toBeGreaterThanOrEqual(2 * BULK);
		if (STRICT_PERF)
			console.info(
				`bulk_update ${BULK} tasks: without a listener ${off.ms.toFixed(0)} ms, with one ${on.ms.toFixed(0)} ms (${on.rows} audit rows)`,
			);
		expect(on.ms).toBeLessThan(BUDGET_MS);
	}, 120_000);
});
