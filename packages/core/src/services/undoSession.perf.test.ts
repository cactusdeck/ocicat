import {
	generateNKeysBetween,
	normalizeSearch,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { projects, taskEvents, tasks } from "../db/schema";
import { expectDefined, seedMembership, seedUser } from "../testing/fixtures";
import { type MemoryFigures, memoryDuring, STRICT_PERF } from "../testing/perf";
import { as, setupTasks } from "../testing/taskFixtures";
import { legacyUndoSession } from "../testing/undoLegacy";
import { createCustomField } from "./customFields";
import { createLabel } from "./labels";
import { createTask, type updateTask, updateTasks } from "./tasks";
import { undoSession } from "./undo";

/**
 * E3-04b: an agent's session of 300 changes over 100 tasks (status, priority,
 * a label, one person assigned, title and a text field), 10 % of them changed
 * again by Ana afterwards, undone in one transaction. While it runs, a
 * `createTask` waits behind it in the single writer queue: how long it takes
 * is how long the undo holds everyone else. `pnpm check:perf:core` prints the
 * figure of 807e7ab's undo (the frozen copy) on the same world.
 */
const TASKS = 100;
const EVENTS = 300;
/** Ana changes again one in ten of the agent's changes. */
const CLASH_EVERY = 10;
// The strict budgets: the lax ones only catch a hang.
const BUDGET_MS = STRICT_PERF ? 300 : 20_000;
/** A write queued behind the undo finishes within this. */
const HOLD_MS = STRICT_PERF ? 400 : 20_000;
/** C15: what undoing 300 descriptions of 20,000 characters may add to the JS heap at its peak. */
const HEAP_GROWTH_MB = 64;
const LONG = 20_000;

type Undo = typeof undoSession;
type Patch = Parameters<typeof updateTask>[3];

const agentOf = (userId: string, workspaceId: string): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: "S1",
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "laptop",
	},
});

/** Ana's project with `TASKS` tasks (inserted directly), Bob's agent and Carol. */
async function baseWorld(description = "") {
	const s = await setupTasks();
	const agent = agentOf(s.bob.id, s.ws.id);
	const carol = await seedUser(s.ctx, { name: "Carol" });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: carol.id });
	const ranks = generateNKeysBetween(null, null, TASKS);
	await s.ctx.db.insert(tasks).values(
		Array.from({ length: TASKS }, (_, i) => {
			const title = `Tarea ${i + 1}`;
			return {
				id: `p-${i + 1}`,
				projectId: s.project.id,
				number: i + 1,
				title,
				searchText: normalizeSearch(title),
				description,
				statusId: s.status("Por hacer").id,
				priority: "none",
				rank: expectDefined(ranks[i]),
				createdBy: s.ana.id,
				createdAt: 1,
				updatedAt: 1,
			};
		}),
	);
	await s.ctx.db
		.update(projects)
		.set({ nextNumber: TASKS + 1 })
		.where(eq(projects.id, s.project.id));
	const ids = Array.from({ length: TASKS }, (_, i) => `p-${i + 1}`);
	return { ...s, agent, carol, ids };
}

/**
 * The session: six bulk calls of the agent, each on half the tasks (each
 * task gets three changes), then Ana changes the same thing again on every
 * tenth task of each call.
 */
async function mixedSession() {
	const w = await baseWorld();
	const admin = as(w.ana.id);
	const label = await createLabel(w.ctx, admin, w.ws.id, {
		name: "bug",
		color: "blue",
	});
	const field = await createCustomField(w.ctx, admin, w.project.id, {
		name: "Notes",
		kind: "text",
	});
	const calls: { agent: Patch; ana: Patch }[] = [
		{
			agent: { statusId: w.status("En curso").id },
			ana: { statusId: w.status("Hecho").id },
		},
		{ agent: { priority: "high" }, ana: { priority: "low" } },
		{ agent: { addLabelIds: [label.id] }, ana: { removeLabelIds: [label.id] } },
		{
			agent: { addAssigneeIds: [w.carol.id] },
			ana: { removeAssigneeIds: [w.carol.id] },
		},
		{ agent: { title: "Revisada" }, ana: { title: "Reviewed by Ana" } },
		{
			agent: { fields: { [field.id]: "note from the agent" } },
			ana: { fields: { [field.id]: "note from Ana" } },
		},
	];
	const halves = calls.map((_, k) => w.ids.filter((_, i) => i % 2 === k % 2));
	for (const [k, call] of calls.entries()) {
		w.ctx.advance(1);
		await updateTasks(w.ctx, w.agent, expectDefined(halves[k]), call.agent);
	}
	for (const [k, call] of calls.entries()) {
		w.ctx.advance(1);
		const again = expectDefined(halves[k]).filter(
			(_, i) => i % CLASH_EVERY === 0,
		);
		await updateTasks(w.ctx, admin, again, call.ana);
	}
	const session = await w.ctx.db
		.select({ id: taskEvents.id })
		.from(taskEvents)
		.where(eq(taskEvents.agentSessionId, "S1"));
	expect(session).toHaveLength(EVENTS);
	return w;
}

/** Undoes the session with `undo`, a `createTask` queued right behind it. */
async function timed(undo: Undo) {
	const w = await mixedSession();
	const t0 = performance.now();
	const run = undo(w.ctx, w.agent, "S1");
	const queued = performance.now();
	const other = createTask(w.ctx, as(w.ana.id), {
		projectId: w.project.id,
		title: "In the meantime",
	}).then(() => performance.now() - queued);
	const out = await run;
	const ms = performance.now() - t0;
	return { out, ms, held: await other };
}

/** `n` characters of text, different for each `seed`. */
const longText = (seed: string, n = LONG) =>
	`${seed} `.repeat(Math.ceil(n / (seed.length + 1))).slice(0, n);

/**
 * 100 tasks whose description has 20,000 characters, rewritten three times
 * by the agent (300 events, each carrying 40,000 characters of before and
 * after), undone; the memory around the undo.
 */
async function longDescriptions(undo: Undo) {
	const w = await baseWorld(longText("Original description"));
	for (const round of [1, 2, 3]) {
		// Past the 10 minutes in which one person's description edits merge.
		w.ctx.advance(11 * 60_000);
		await updateTasks(w.ctx, w.agent, w.ids, {
			description: longText(`Version ${round} by the agent`),
		});
	}
	let out = { undone: 0, skipped: [] as unknown[] };
	const memory = await memoryDuring(w.ctx, async () => {
		out = await undo(w.ctx, w.agent, "S1");
	});
	const after = await w.ctx.db
		.select({ description: tasks.description })
		.from(tasks)
		.where(eq(tasks.id, "p-1"));
	return { out, memory, description: after[0]?.description };
}

const mb = (n: number) => n.toFixed(1);
const growth = (m: MemoryFigures) =>
	`heap ${mb(m.heap.before)} → peak ${mb(m.heap.peak)} (+${mb(m.heap.peak - m.heap.before)}) → ${mb(m.heap.after)} MB, rss ${mb(m.rss.before)} → peak ${mb(m.rss.peak)} (+${mb(m.rss.peak - m.rss.before)}) → ${mb(m.rss.after)} MB`;

describe("undoSession of 300 events", () => {
	it("stays within budget, and a write queued behind it waits little", async () => {
		const now = await timed(undoSession);
		expect(now.out.undone).toBe(EVENTS - EVENTS / CLASH_EVERY);
		expect(now.out.skipped).toHaveLength(EVENTS / CLASH_EVERY);
		expect(new Set(now.out.skipped.map((s) => s.reason))).toEqual(
			new Set(["changed_since"]),
		);
		// The figures, and 807e7ab's on the same world, only in `pnpm check:perf:core`.
		if (STRICT_PERF) {
			const before = await timed(legacyUndoSession);
			expect(before.out.undone).toBe(now.out.undone);
			expect(before.out.skipped).toHaveLength(now.out.skipped.length);
			console.info(
				`undoSession ${EVENTS} events over ${TASKS} tasks: ${now.ms.toFixed(0)} ms, a createTask queued behind it ${now.held.toFixed(0)} ms (807e7ab: ${before.ms.toFixed(0)} ms, ${before.held.toFixed(0)} ms)`,
			);
		}
		expect(now.ms).toBeLessThan(BUDGET_MS);
		expect(now.held).toBeLessThan(HOLD_MS);
	}, 120_000);

	it("undoes 300 descriptions of 20,000 characters without the heap growing past its ceiling", async () => {
		const now = await longDescriptions(undoSession);
		expect(now.out).toEqual({ undone: EVENTS, skipped: [] });
		expect(now.description).toBe(longText("Original description"));
		if (STRICT_PERF) {
			const before = await longDescriptions(legacyUndoSession);
			expect(before.out).toEqual(now.out);
			console.info(
				`undoSession of ${EVENTS} descriptions of ${LONG} characters: ${growth(now.memory)} (807e7ab: ${growth(before.memory)})`,
			);
		}
		expect(now.memory.heap.peak - now.memory.heap.before).toBeLessThan(
			HEAP_GROWTH_MB,
		);
	}, 120_000);
});
