import {
	generateNKeysBetween,
	normalizeSearch,
	PulsoError,
	UNDOABLE_EVENT_KINDS,
} from "@cactusdeck/pulso-shared";
import { and, desc, eq, like } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { PG_PREPARE_MAX } from "../db/dialect";
import {
	projects,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
} from "../db/schema";
import { runTx } from "../db/tx";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedUser,
} from "../testing/fixtures";
import { txStatements } from "../testing/queryCount";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { legacyUndoSession } from "../testing/undoLegacy";
import { createComment } from "./comments";
import { createCustomField } from "./customFields";
import { createCycle } from "./cycles";
import { createLabel } from "./labels";
import { createMilestone } from "./milestones";
import { addRelation, removeRelation } from "./relations";
import { createTaskAccess } from "./taskReads";
import { createTask, updateTasks } from "./tasks";
import { undoSession } from "./undo";
import { loadUndoSnapshot } from "./undoSnapshot";

// Undoing an agent's session runs in the writer's transaction: on a real
// PostgreSQL each statement is a round trip while everyone else waits.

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
		name: "portátil",
	},
});

/** The most tasks one bulk call takes (MCP_BULK_MAX). */
const BULK = 100;

/** `ids` in calls of at most `BULK`. */
function* bulks(ids: string[]) {
	for (let i = 0; i < ids.length; i += BULK) yield ids.slice(i, i + BULK);
}

/** Inserts `n` tasks of Ana's into the project directly (and moves its next number past them). */
async function insertTasks(
	s: Awaited<ReturnType<typeof setupTasks>>,
	projectId: string,
	statusId: string,
	prefix: string,
	n: number,
	over: Partial<typeof tasks.$inferInsert> = {},
): Promise<string[]> {
	const [project] = await s.ctx.db
		.select({ nextNumber: projects.nextNumber })
		.from(projects)
		.where(eq(projects.id, projectId));
	const first = expectDefined(project, "project").nextNumber;
	const [last] = await s.ctx.db
		.select({ rank: tasks.rank })
		.from(tasks)
		.where(eq(tasks.projectId, projectId))
		.orderBy(desc(tasks.rank))
		.limit(1);
	const ranks = generateNKeysBetween(last?.rank ?? null, null, n);
	const rows = Array.from({ length: n }, (_, i) => {
		const title = `Tarea ${prefix}${i}`;
		return {
			id: `${prefix}${i}`,
			projectId,
			number: first + i,
			title,
			searchText: normalizeSearch(title),
			statusId,
			priority: "none",
			rank: expectDefined(ranks[i]),
			createdBy: s.ana.id,
			createdAt: 1,
			updatedAt: 1,
			...over,
		};
	});
	for (let i = 0; i < rows.length; i += BULK)
		await s.ctx.db.insert(tasks).values(rows.slice(i, i + BULK));
	await s.ctx.db
		.update(projects)
		.set({ nextNumber: first + n })
		.where(eq(projects.id, projectId));
	return rows.map((r) => r.id);
}

/** Bob's agent (a member, not an admin) closes `n` tasks and raises their priority. */
async function closeAndRaise(n: number) {
	const s = await setupTasks();
	const agent = agentOf(s.bob.id, s.ws.id);
	const ids = await insertTasks(
		s,
		s.project.id,
		s.status("Por hacer").id,
		"u-",
		n,
	);
	for (const some of bulks(ids))
		await updateTasks(s.ctx, agent, some, { statusId: s.status("Hecho").id });
	for (const some of bulks(ids))
		await updateTasks(s.ctx, agent, some, { priority: "high" });
	return { s, agent };
}

/** …then undoes it all: the statements of the undo. */
async function undoStatements(n: number): Promise<string[]> {
	const { s, agent } = await closeAndRaise(n);
	let undone = 0;
	const sqls = await txStatements(s.ctx, async () => {
		undone = (await undoSession(s.ctx, agent, "S1")).undone;
	});
	expect(undone).toBe(2 * n);
	return sqls;
}

const ACCESS =
	/"is_instance_admin"|from "memberships"|from "projects"|from "project_members"|from "project_teams"/;

/** A statement that writes. */
const WRITE = /^\s*(insert|update|delete)\b/i;

type Kind = (typeof UNDOABLE_EVENT_KINDS)[number];
/** A relation call writes an event on each of its two tasks. */
const PAIRED: readonly Kind[] = ["relation_added", "relation_removed"];

/** Calls per kind so the session has exactly `n` events, every kind several times. */
function callsPerKind(n: number): Map<Kind, number> {
	const weight = (k: Kind) => (PAIRED.includes(k) ? 2 : 1);
	const unit = UNDOABLE_EVENT_KINDS.reduce((sum, k) => sum + weight(k), 0);
	const base = Math.floor(n / unit);
	let rest = n - base * unit;
	const calls = new Map<Kind, number>();
	for (const k of UNDOABLE_EVENT_KINDS) {
		const extra = rest > 0 && weight(k) === 1 ? 1 : 0;
		rest -= extra;
		calls.set(k, base + extra);
	}
	if (rest !== 0) throw new Error(`no mix of ${n} events`);
	return calls;
}

/**
 * Bob's agent makes `n` changes of every undoable kind, on two projects, each
 * on a task of Ana's prepared for it (or a task it creates): titles,
 * descriptions, statuses, priorities, estimates, dates, parents, types,
 * epics, cycles, milestones, a text field, the primary, Carol added and taken
 * away, a label added and taken away, relations added and taken away, new
 * tasks and comments. Nobody touches them afterwards and nothing reassigns an
 * agent (C8: wake-ups grow with the tasks whose agent comes back).
 */
async function everyKindSession(n: number) {
	const s = await setupTasks();
	const agent = agentOf(s.bob.id, s.ws.id);
	const admin = as(s.ana.id);
	const carol = await seedUser(s.ctx, { name: "Carol" });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: carol.id });
	const two = await seedProject(s.ctx, { workspaceId: s.ws.id, key: "DOS" });
	const status2 = (name: string) =>
		expectDefined(
			two.statuses.find((x) => x.name === name),
			name,
		).id;
	const label = await createLabel(s.ctx, admin, s.ws.id, {
		name: "bug",
		color: "blue",
	});
	const milestone = await createMilestone(s.ctx, admin, s.ws.id, {
		name: "M1",
	});
	const sides = [];
	for (const [i, p] of [
		{ id: s.project.id, status: (name: string) => s.status(name).id },
		{ id: two.project.id, status: status2 },
	].entries()) {
		const status = p.status;
		const [anchor, epic] = [
			...(await insertTasks(s, p.id, status("Por hacer"), `a${i}-`, 1)),
			...(await insertTasks(s, p.id, status("Por hacer"), `e${i}-`, 1, {
				type: "epic",
			})),
		];
		const cycle = await createCycle(
			s.ctx,
			admin,
			p.id,
			{ name: `C${i}`, startDate: "2026-01-01", endDate: "2026-01-14" },
			{ today: "2026-01-01" },
		);
		const field = await createCustomField(s.ctx, admin, p.id, {
			name: "Notas",
			kind: "text",
		});
		sides.push({
			projectId: p.id,
			todo: status("Por hacer"),
			started: status("En curso"),
			anchor: expectDefined(anchor),
			epic: expectDefined(epic),
			cycle: cycle.id,
			field: field.id,
		});
	}
	const [one, other] = [expectDefined(sides[0]), expectDefined(sides[1])];
	const side = (j: number) => (j % 2 === 0 ? one : other);

	for (const [kind, count] of callsPerKind(n)) {
		s.ctx.advance(1);
		if (kind === "created") {
			for (let j = 0; j < count; j++)
				await createTask(s.ctx, agent, {
					projectId: side(j).projectId,
					title: `Nueva ${j}`,
				});
			continue;
		}
		// The tasks of this kind, half in each project, prepared by Ana.
		const mine: { id: string; at: (typeof sides)[number] }[] = [];
		for (let j = 0; j < count; j++) {
			const at = side(j);
			const [id] = await insertTasks(
				s,
				at.projectId,
				at.todo,
				`${kind}-${j}-`,
				1,
			);
			mine.push({ id: expectDefined(id), at });
		}
		const ids = mine.map((m) => m.id);
		if (kind === "primary_assignee" || kind === "assignee_removed") {
			await s.ctx.db.insert(taskAssignees).values(
				ids.flatMap((taskId) => [
					{ taskId, userId: s.ana.id, createdAt: 1 },
					{ taskId, userId: carol.id, createdAt: 1 },
				]),
			);
			if (kind === "primary_assignee")
				await s.ctx.db
					.update(tasks)
					.set({ primaryAssigneeId: s.ana.id })
					.where(like(tasks.id, `${kind}-%`));
		}
		if (kind === "assignee_added")
			await s.ctx.db
				.insert(taskAssignees)
				.values(
					ids.map((taskId) => ({ taskId, userId: s.ana.id, createdAt: 1 })),
				);
		if (kind === "label_removed")
			await s.ctx.db
				.insert(taskLabels)
				.values(ids.map((taskId) => ({ taskId, labelId: label.id })));
		if (kind === "relation_removed")
			await s.ctx.db.insert(taskRelations).values(
				mine.map((m) => ({
					id: `rel-${m.id}`,
					fromTaskId: m.id,
					toTaskId: m.at.anchor,
					type: "relates",
					createdBy: s.ana.id,
					createdAt: 1,
				})),
			);
		s.ctx.advance(1);
		switch (kind) {
			case "relation_added":
				for (const m of mine)
					await addRelation(s.ctx, agent, m.id, {
						type: "blocks",
						taskId: m.at.anchor,
					});
				continue;
			case "relation_removed":
				for (const m of mine) await removeRelation(s.ctx, agent, `rel-${m.id}`);
				continue;
			case "comment_added":
				for (const m of mine)
					await createComment(s.ctx, agent, m.id, { body: "Visto" });
				continue;
		}
		for (const at of sides) {
			const some = mine.filter((m) => m.at === at).map((m) => m.id);
			if (some.length === 0) continue;
			const patch = {
				title: { title: "Revisada" },
				description: { description: "Con más detalle" },
				status: { statusId: at.started },
				priority: { priority: "high" as const },
				estimate: { estimate: 3 },
				start_date: { startDate: "2026-02-01" },
				due_date: { dueDate: "2026-03-01" },
				parent: { parentId: at.anchor },
				type: { type: "bug" as const },
				epic: { epicId: at.epic },
				cycle: { cycleId: at.cycle },
				milestone: { milestoneId: milestone.id },
				field: { fields: { [at.field]: "nota" } },
				primary_assignee: { primaryAssigneeId: carol.id },
				assignee_added: { addAssigneeIds: [carol.id] },
				assignee_removed: { removeAssigneeIds: [carol.id] },
				label_added: { addLabelIds: [label.id] },
				label_removed: { removeLabelIds: [label.id] },
			}[kind];
			await updateTasks(s.ctx, agent, some, patch);
		}
	}
	const session = await s.ctx.db
		.select({ kind: taskEvents.kind })
		.from(taskEvents)
		.where(eq(taskEvents.agentSessionId, "S1"));
	expect(session).toHaveLength(n);
	expect(new Set(session.map((e) => e.kind))).toEqual(
		new Set(UNDOABLE_EVENT_KINDS),
	);
	let result = { undone: 0, skipped: [] as { reason: string }[] };
	const sqls = await txStatements(s.ctx, async () => {
		result = await undoSession(s.ctx, agent, "S1");
	});
	const written = await s.ctx.db
		.select({ id: taskEvents.id })
		.from(taskEvents)
		.where(like(taskEvents.data, '%"undoOf":%'));
	return { sqls, result, history: written.length };
}

describe("undoSession: statements", () => {
	it("checks the actor's access once for the session, not per event", async () => {
		const five = await undoStatements(5);
		const ten = await undoStatements(10);
		const access = (sqls: string[]) =>
			sqls.filter((q) => ACCESS.test(q)).length;
		expect(access(ten)).toBe(access(five));
	});

	// C8: with every kind of event on two projects and the same people, 150
	// and 300 events cost the same statements, at most 60. What does grow is
	// per project (access, `project.write`, the other side of a relation), per
	// person who may come back as an assignee (`unassignable`), per task whose
	// agent is woken again, and one history insert per 500 rows; this mix
	// keeps all of those fixed (300 events write fewer than 500 history rows).
	it("costs the same statements for 150 and for 300 events of every kind, at most 60", async () => {
		const half = await everyKindSession(150);
		const full = await everyKindSession(300);
		for (const [n, run] of [
			[150, half],
			[300, full],
		] as const) {
			expect(run.result.undone + run.result.skipped.length).toBe(n);
			expect(run.history).toBeLessThan(500);
		}
		expect(full.sqls.length).toBe(half.sqls.length);
		expect(full.sqls.length).toBeLessThanOrEqual(60);
	}, 120_000);
});

describe("undoSession: size limits", () => {
	it("undoes a session of 500 events, the most it takes", async () => {
		const sqls = await undoStatements(250);
		expect(sqls.length).toBeLessThanOrEqual(60);
	}, 120_000);

	it("refuses 501 events before writing anything", async () => {
		const s = await setupTasks();
		const agent = agentOf(s.bob.id, s.ws.id);
		const ids = await insertTasks(
			s,
			s.project.id,
			s.status("Por hacer").id,
			"u-",
			167,
		);
		for (const patch of [
			{ statusId: s.status("Hecho").id },
			{ priority: "high" as const },
			{ title: "Revisada" },
		])
			for (const some of bulks(ids))
				await updateTasks(s.ctx, agent, some, patch);
		let error: unknown = null;
		const sqls = await txStatements(s.ctx, async () => {
			error = await rejection(undoSession(s.ctx, agent, "S1"));
		});
		expect(error).toBeInstanceOf(PulsoError);
		expect(error).toMatchObject({
			code: "validation",
			details: { field: "sessionId", max: 500 },
		});
		expect(sqls.length).toBeGreaterThan(0);
		expect(sqls.filter((q) => WRITE.test(q))).toEqual([]);
		const marked = await s.ctx.db
			.select({ id: taskEvents.id })
			.from(taskEvents)
			.where(like(taskEvents.data, '%"undoOf":%'));
		expect(marked).toEqual([]);
	}, 120_000);

	it("says not_found for a session with no events, as 807e7ab did", async () => {
		const s = await setupTasks();
		const agent = agentOf(s.bob.id, s.ws.id);
		const now = await rejection(undoSession(s.ctx, agent, "S1"));
		const before = await rejection(legacyUndoSession(s.ctx, agent, "S1"));
		expect(now).toMatchObject({
			code: "not_found",
			text: { es: "No encontramos ese cambio" },
		});
		expect(now).toMatchObject({
			code: (before as PulsoError).code,
			text: { es: (before as PulsoError).message },
		});
	});

	// Ana's 5,000 later title changes are of another kind than the agent's
	// priority change: the later history is read by (task, kind), so they are
	// never loaded, and what is loaded keeps keys, never `data`.
	it("never loads 5,000 later events of another kind, and keeps only keys of the later history", async () => {
		const s = await setupTasks();
		const agent = agentOf(s.bob.id, s.ws.id);
		const [id] = await insertTasks(
			s,
			s.project.id,
			s.status("Por hacer").id,
			"u-",
			1,
		);
		const taskId = expectDefined(id);
		await updateTasks(s.ctx, agent, [taskId], { priority: "high" });
		const later = Array.from({ length: 5000 }, (_, i) => ({
			id: `later-${String(i).padStart(5, "0")}`,
			taskId,
			actorId: s.ana.id,
			via: "web",
			kind: "title",
			data: JSON.stringify({ from: `Título ${i}`, to: `Título ${i + 1}` }),
			createdAt: 10_000 + i,
		}));
		for (let i = 0; i < later.length; i += 500)
			await s.ctx.db.insert(taskEvents).values(later.slice(i, i + 500));

		const rows = await s.ctx.db
			.select()
			.from(taskEvents)
			.where(
				and(eq(taskEvents.agentSessionId, "S1"), eq(taskEvents.taskId, taskId)),
			)
			.orderBy(desc(taskEvents.createdAt), desc(taskEvents.id));
		const snap = await runTx(s.ctx, (tx) =>
			loadUndoSnapshot(
				s.ctx,
				agent,
				tx,
				rows,
				createTaskAccess(s.ctx, agent, tx),
			),
		);
		const loaded = snap.later.get(taskId) ?? [];
		expect(loaded.map((e) => e.kind)).toEqual(["priority"]);
		for (const e of loaded)
			expect(Object.keys(e).sort()).toEqual([
				"createdAt",
				"id",
				"keys",
				"kind",
				"undo",
			]);

		let out = { undone: 0, skipped: [] as unknown[] };
		const sqls = await txStatements(s.ctx, async () => {
			out = await undoSession(s.ctx, agent, "S1");
		});
		expect(out).toEqual({ undone: 1, skipped: [] });
		const reads = sqls.filter((q) => /p\.task_id, p\.kind/.test(q));
		expect(reads).toHaveLength(1);
		// Its columns: ids, kinds, instants, whether it is an undo (by the key
		// `undoOf`), and `data` only for the kinds whose keys say which thing
		// (read in JS, as 807e7ab did): never a title's or a description's,
		// never cast to JSON in SQL, and a short statement.
		const read = expectDefined(reads[0]);
		expect(read.length).toBeLessThanOrEqual(PG_PREPARE_MAX.sqlLength);
		expect(read).not.toMatch(
			/"data"::json|json_extract\((?:"task_events"\.)?"data"/i,
		);
		const columns = read
			.split(/ from "task_events"/i)[0]
			?.replace(
				/CASE WHEN \((?:"task_events"\."kind" = (?:\$\d+|\?)(?: or )?)+\) THEN (?:"task_events"\.)?"data" END/g,
				"",
			)
			.replace(/(?:"task_events"\.)?"data" like/gi, "");
		expect(columns).toMatch(/"id", "task_id", "kind", "created_at"/);
		expect(columns).not.toMatch(/"data"/);
	}, 60_000);
});
