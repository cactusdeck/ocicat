import { normalizeSearch, PulsoExport } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	comments,
	taskAssignees,
	taskEvents,
	taskLabels,
	tasks,
} from "../db/schema";
import { seedLabel } from "../testing/fixtures";
import { STRICT_PERF } from "../testing/perf";
import { countQueries } from "../testing/queryCount";
import { as, setupTasks } from "../testing/taskFixtures";
import {
	EXPORT_PAGE,
	exportProjectJson,
	exportTasksCsv,
	exportWorkspaceJson,
} from "./exports";

const TASKS = 10_000;
const PAGES = TASKS / EXPORT_PAGE;
// Spec 10: the first byte of a 10,000-task export within a second. Strict on
// a quiet machine (`pnpm check:perf:core`); a regression ceiling otherwise.
const FIRST_CHUNK_MS = STRICT_PERF ? 1000 : 5000;
const QUERIES_PER_PAGE_MAX = 20;
/** V8 puts a string of 128 KB or more (one-byte characters) in its large-object space. */
const LARGE_OBJECT_CHARS = 128 * 1024;

const chunks = <T>(items: T[], size: number): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

/** One project with 10,000 tasks, each with an assignee, a label, a comment and an event. */
async function bigProject() {
	const w = await setupTasks();
	const { ctx, ana, bob, project, status } = w;
	const label = await seedLabel(ctx, { workspaceId: w.ws.id, name: "l" });
	const statusIds = ["Por hacer", "En curso", "Hecho"].map((n) => status(n).id);
	const taskRows: (typeof tasks.$inferInsert)[] = [];
	const assigneeRows: (typeof taskAssignees.$inferInsert)[] = [];
	const labelRows: (typeof taskLabels.$inferInsert)[] = [];
	const commentRows: (typeof comments.$inferInsert)[] = [];
	const eventRows: (typeof taskEvents.$inferInsert)[] = [];
	for (let i = 1; i <= TASKS; i++) {
		const id = `t-${i}`;
		const title = `Tarea ${i} con un título de longitud normal`;
		taskRows.push({
			id,
			projectId: project.id,
			number: i,
			title,
			searchText: normalizeSearch(title),
			description: `Descripción de la tarea ${i}. `.repeat(10),
			statusId: statusIds[i % 3] ?? "",
			priority: "medium",
			rank: `a${String(i).padStart(6, "0")}`,
			createdBy: ana.id,
			createdAt: 1_000 + i,
			updatedAt: 2_000 + i,
		});
		assigneeRows.push({
			taskId: id,
			userId: i % 2 ? ana.id : bob.id,
			createdAt: 1,
		});
		labelRows.push({ taskId: id, labelId: label.id });
		commentRows.push({
			id: `c-${i}`,
			taskId: id,
			authorId: bob.id,
			body: `Comentario ${i}`,
			createdAt: 3_000 + i,
		});
		eventRows.push({
			id: `e-${i}`,
			taskId: id,
			actorId: ana.id,
			via: "web",
			kind: "created",
			data: "{}",
			createdAt: 1_000 + i,
		});
	}
	for (const part of chunks(taskRows, 400))
		await ctx.db.insert(tasks).values(part);
	for (const part of chunks(assigneeRows, 2000))
		await ctx.db.insert(taskAssignees).values(part);
	for (const part of chunks(labelRows, 2000))
		await ctx.db.insert(taskLabels).values(part);
	for (const part of chunks(commentRows, 1000))
		await ctx.db.insert(comments).values(part);
	for (const part of chunks(eventRows, 1000))
		await ctx.db.insert(taskEvents).values(part);
	return { ...w, actor: as(ana.id) };
}

type Run = {
	first: string;
	firstMs: number;
	chunks: string[];
	queries: number[];
};

/** Pulls the export chunk by chunk, timing the first and counting the queries behind each. */
async function pull(
	ctx: Parameters<typeof countQueries>[0],
	make: () => AsyncGenerator<string>,
): Promise<Run> {
	const it = make();
	const t0 = performance.now();
	const out: string[] = [];
	const queries: number[] = [];
	let firstMs = 0;
	for (;;) {
		const { result, queries: n } = await countQueries(ctx, () => it.next());
		if (out.length === 0) firstMs = performance.now() - t0;
		if (result.done) break;
		out.push(result.value);
		queries.push(n);
	}
	return { first: out[0] ?? "", firstMs, chunks: out, queries };
}

const report = (name: string, run: Run) => {
	const pages = run.queries.slice(1, -1).filter((n) => n > 0);
	const largest = Math.max(...run.chunks.map((c) => c.length));
	console.log(
		`${name}: first chunk ${run.firstMs.toFixed(1)} ms, ${run.chunks.length} chunks, queries per page ${Math.min(...pages)}–${Math.max(...pages)}, largest chunk ${(largest / 1024).toFixed(0)} KB`,
	);
};

describe("export budget (10,000 tasks)", () => {
	it("JSON reads a page of 500 at a time in small pieces, the first before any task is read, with a constant number of queries", async () => {
		const { ctx, actor, project } = await bigProject();
		const run = await pull(ctx, () =>
			exportProjectJson(ctx, actor, project.id),
		);
		report("project JSON", run);
		// The head (no task yet), then the tasks in pieces, then the tail.
		expect(run.first.endsWith('"tasks":[')).toBe(true);
		// No piece is a "large object" for the JS engine (≥ 128 KB), which only a full
		// collection frees: a slow download would pile up its pages until then.
		expect(Math.max(...run.chunks.map((c) => c.length))).toBeLessThan(
			LARGE_OBJECT_CHARS,
		);
		expect(run.firstMs).toBeLessThanOrEqual(FIRST_CHUNK_MS);
		// Each page is read once (the pieces after its first cost no query), and the same
		// work per page costs the same queries: nothing grows with the export.
		const perPage = run.queries.slice(1, -1).filter((n) => n > 0);
		expect(perPage).toHaveLength(PAGES);
		expect(Math.max(...perPage)).toBeLessThanOrEqual(QUERIES_PER_PAGE_MAX);
		expect(new Set(perPage).size).toBe(1);
		const doc = PulsoExport.parse(JSON.parse(run.chunks.join("")));
		expect(doc.tasks).toHaveLength(TASKS);
		expect(doc.tasks[TASKS - 1]?.comments).toHaveLength(1);
	}, 180_000);

	it("the workspace JSON streams the same way", async () => {
		const { ctx, actor, ws } = await bigProject();
		const run = await pull(ctx, () => exportWorkspaceJson(ctx, actor, ws.id));
		report("workspace JSON", run);
		expect(Math.max(...run.chunks.map((c) => c.length))).toBeLessThan(
			LARGE_OBJECT_CHARS,
		);
		expect(run.firstMs).toBeLessThanOrEqual(FIRST_CHUNK_MS);
		const perPage = run.queries.slice(1, -1).filter((n) => n > 0);
		expect(perPage).toHaveLength(PAGES);
		expect(new Set(perPage).size).toBe(1);
	}, 180_000);

	it("CSV streams the header first, then 500 rows per chunk, with a constant number of queries", async () => {
		const { ctx, actor, ws } = await bigProject();
		const run = await pull(ctx, () =>
			exportTasksCsv(ctx, actor, { workspaceId: ws.id }),
		);
		const pages = run.queries.slice(1);
		console.log(
			`workspace CSV: first chunk ${run.firstMs.toFixed(1)} ms, ${run.chunks.length} chunks, queries per page ${Math.min(...pages)}–${Math.max(...pages)}`,
		);
		expect(run.first.startsWith("\uFEFFProyecto,Ref,")).toBe(true);
		expect(run.first.split("\r\n")).toHaveLength(2);
		expect(run.chunks).toHaveLength(1 + PAGES);
		expect(
			run.chunks
				.slice(1)
				.every((c) => c.split("\r\n").length - 1 === EXPORT_PAGE),
		).toBe(true);
		expect(run.firstMs).toBeLessThanOrEqual(FIRST_CHUNK_MS);
		expect(Math.max(...pages)).toBeLessThanOrEqual(QUERIES_PER_PAGE_MAX);
		expect(new Set(pages).size).toBe(1);
	}, 180_000);
});
