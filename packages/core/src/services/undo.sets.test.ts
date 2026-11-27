import { WEBHOOK_EVENTS } from "@cactusdeck/pulso-shared";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	comments,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
	webhookEventDeliveries,
} from "../db/schema";
import { afterCommitIdle } from "../db/tx";
import type { AfterCommitEvent, TaskEventsHookArgs } from "../extensions";
import { expectDefined, seedLabel, seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createComment } from "./comments";
import { addRelation, removeRelation } from "./relations";
import { createTask, updateTask } from "./tasks";
import { undoEvent, undoSession } from "./undo";
import { createWebhook } from "./webhooks";

// E3-04b: the session undo reads by table, decides in memory and writes by
// sets. One `it` per line 1, 2, 3 and 5 of the plan's Review Focus, and the
// three differences the owner and the controller accepted (one listener call,
// one instant, workspace webhooks merged per task).

const tokenActor = (
	userId: string,
	workspaceId: string,
	id = "tok-1",
	sessionId = "S1",
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: sessionId,
	token: {
		id,
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "portátil",
	},
});

async function world() {
	const w = await setupTasks();
	const agent = tokenActor(w.ana.id, w.ws.id);
	const mk = async (
		title: string,
		over: Partial<typeof tasks.$inferInsert> = {},
	) =>
		seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: w.status("Por hacer").id,
			title,
			...over,
		});
	const row = async (id: string) =>
		expectDefined(
			(await w.ctx.db.select().from(tasks).where(eq(tasks.id, id)))[0],
			"task",
		);
	/** The agent's (not undo) events of a task and kind, oldest first. */
	const events = async (taskId: string, kind: string) =>
		(
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(and(eq(taskEvents.taskId, taskId), eq(taskEvents.kind, kind)))
				.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
		).filter((e) => !e.data.includes("undoOf"));
	const undoRows = async () =>
		(await w.ctx.db.select().from(taskEvents)).filter((e) =>
			e.data.includes('"undoOf":'),
		);
	/** What an undo may change, to compare before and after. */
	const tables = async () => ({
		tasks: await w.ctx.db.select().from(tasks).orderBy(asc(tasks.id)),
		events: await w.ctx.db
			.select()
			.from(taskEvents)
			.orderBy(asc(taskEvents.id)),
		assignees: await w.ctx.db
			.select()
			.from(taskAssignees)
			.orderBy(asc(taskAssignees.taskId), asc(taskAssignees.userId)),
		labels: await w.ctx.db
			.select()
			.from(taskLabels)
			.orderBy(asc(taskLabels.taskId), asc(taskLabels.labelId)),
		relations: await w.ctx.db
			.select()
			.from(taskRelations)
			.orderBy(asc(taskRelations.id)),
		comments: await w.ctx.db.select().from(comments).orderBy(asc(comments.id)),
	});
	return { ...w, agent, mk, row, events, undoRows, tables };
}

describe("undoSession by sets: concurrent edits (Review Focus 1)", () => {
	it("A→B by the agent and B→A→B by someone else on a title, an assignee, a label and a relation: all changed_since, nothing written", async () => {
		const w = await world();
		const t = await w.mk("A");
		const other = await w.mk("otra");
		const label = await seedLabel(w.ctx, { workspaceId: w.ws.id, name: "bug" });
		const ana = as(w.ana.id);
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, {
			title: "B",
			addAssigneeIds: [w.bob.id],
			addLabelIds: [label.id],
		});
		const rel = await addRelation(w.ctx, w.agent, t.id, {
			type: "relates",
			taskId: other.id,
		});
		w.ctx.advance(10);
		await updateTask(w.ctx, ana, t.id, {
			title: "A",
			removeAssigneeIds: [w.bob.id],
			removeLabelIds: [label.id],
		});
		await removeRelation(w.ctx, ana, rel.id);
		w.ctx.advance(10);
		await updateTask(w.ctx, ana, t.id, {
			title: "B",
			addAssigneeIds: [w.bob.id],
			addLabelIds: [label.id],
		});
		await addRelation(w.ctx, ana, t.id, { type: "relates", taskId: other.id });
		const before = await w.tables();
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out.undone).toBe(0);
		expect(out.skipped.length).toBeGreaterThanOrEqual(5);
		expect(new Set(out.skipped.map((s) => s.reason))).toEqual(
			new Set(["changed_since"]),
		);
		expect(await w.tables()).toEqual(before);
	});

	it("a createTask launched during undoSession sees all the writes or none", async () => {
		const w = await world();
		const ids: string[] = [];
		for (let i = 0; i < 6; i++) ids.push((await w.mk(`t${i}`)).id);
		for (const id of ids) {
			w.ctx.advance(10);
			await updateTask(w.ctx, w.agent, id, { priority: "high" });
		}
		const seen: string[][] = [];
		w.ctx.hooks.taskEvents = [
			async (a: TaskEventsHookArgs) => {
				if (
					!a.entries.some((e) => e.events.some((ev) => ev.kind === "created"))
				)
					return;
				const rows = await a.tx
					.select({ id: tasks.id, priority: tasks.priority })
					.from(tasks);
				seen.push(
					rows.filter((r) => ids.includes(r.id)).map((r) => r.priority),
				);
			},
		];
		const undoing = undoSession(w.ctx, w.agent, "S1");
		const creating = createTask(w.ctx, as(w.ana.id), {
			projectId: w.project.id,
			title: "En cola",
		});
		const [out] = await Promise.all([undoing, creating]);
		expect(out.undone).toBe(6);
		expect(seen).toEqual([ids.map(() => "none")]);
	});
});

describe("undoSession by sets: tasks deleted or moved (Review Focus 2)", () => {
	it("a task created and undone in the same pass: the older relation_added that names it is undone on one side only", async () => {
		const w = await world();
		const t1 = await w.mk("uno");
		w.ctx.advance(200);
		const t2 = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "creada",
		});
		// A clock that went back: the relation is older than the creation it names.
		w.ctx.advance(-100);
		await addRelation(w.ctx, w.agent, t1.id, {
			type: "relates",
			taskId: t2.id,
		});
		const [onT2] = await w.events(t2.id, "relation_added");
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({
			undone: 2,
			skipped: [
				{
					eventId: expectDefined(onT2, "t2 side").id,
					reason: "changed_since",
				},
			],
		});
		expect((await w.row(t2.id)).deletedAt).not.toBeNull();
		expect(await w.ctx.db.select().from(taskRelations)).toEqual([]);
		const undo = await w.undoRows();
		expect(undo.map((e) => [e.taskId, e.kind]).sort()).toEqual(
			[
				[t1.id, "relation_removed"],
				[t2.id, "deleted"],
			].sort(),
		);
	});

	it("a parent change undone first lets the creation under it go (sub-tasks are read in the pass's state)", async () => {
		const w = await world();
		w.ctx.advance(10);
		const parent = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "padre",
		});
		w.ctx.advance(10);
		const sub = await createTask(w.ctx, as(w.bob.id), {
			projectId: w.project.id,
			title: "de Bob",
		});
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, sub.id, { parentId: parent.id });
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({ undone: 2, skipped: [] });
		expect((await w.row(sub.id)).parentId).toBeNull();
		expect((await w.row(parent.id)).deletedAt).not.toBeNull();
	});
});

describe("undoSession by sets: partial undo (Review Focus 3)", () => {
	it("a family is all or nothing, retried inside the group; a session undone in part finishes the rest; twice in a row finds nothing", async () => {
		const w = await world();
		const t = await w.mk("t");
		const u = await w.mk("u");
		await w.ctx.db
			.insert(taskAssignees)
			.values({ taskId: t.id, userId: w.bob.id, createdAt: 1 });
		await w.ctx.db
			.update(tasks)
			.set({ primaryAssigneeId: w.bob.id })
			.where(eq(tasks.id, t.id));
		w.ctx.advance(10);
		// One call: Bob leaves and stops being primary (one group).
		await updateTask(w.ctx, w.agent, t.id, { removeAssigneeIds: [w.bob.id] });
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, u.id, { priority: "high" });
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, u.id, { title: "u2" });
		// Part of the session, undone event by event first.
		const [title] = await w.events(u.id, "title");
		expect(
			await undoEvent(w.ctx, w.agent, expectDefined(title, "title").id),
		).toEqual({ undone: true });
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({ undone: 3, skipped: [] });
		const r = await w.row(t.id);
		expect(r.primaryAssigneeId).toBe(w.bob.id);
		expect(
			(await w.ctx.db.select().from(taskAssignees)).map((a) => a.userId),
		).toEqual([w.bob.id]);
		expect((await w.row(u.id)).priority).toBe("none");
		expect(await undoSession(w.ctx, w.agent, "S1")).toEqual({
			undone: 0,
			skipped: [],
		});
	});

	it("forbidden for a member on someone else's change and for another token on undoEvent; a token of the session undoes only its own", async () => {
		const w = await world();
		const t = await w.mk("t");
		await createComment(w.ctx, w.agent, t.id, { body: "hola" });
		const second = tokenActor(w.ana.id, w.ws.id, "tok-2");
		w.ctx.advance(10);
		await updateTask(w.ctx, second, t.id, { priority: "high" });
		const [comment] = await w.events(t.id, "comment_added");
		const [priority] = await w.events(t.id, "priority");
		const commentId = expectDefined(comment, "comment").id;
		expect(await undoEvent(w.ctx, as(w.bob.id), commentId)).toEqual({
			undone: false,
			reason: "forbidden",
		});
		expect(
			await undoEvent(w.ctx, w.agent, expectDefined(priority, "p").id),
		).toEqual({ undone: false, reason: "forbidden" });
		// Each token's session undo takes only what that token did.
		expect(await undoSession(w.ctx, second, "S1")).toEqual({
			undone: 1,
			skipped: [],
		});
		expect(await undoSession(w.ctx, w.agent, "S1")).toEqual({
			undone: 1,
			skipped: [],
		});
		expect(await w.ctx.db.select().from(comments)).toEqual([]);
	});
});

describe("undoSession by sets: order and atomicity (Review Focus 5)", () => {
	it("newest to oldest, ties of createdAt broken by id", async () => {
		const w = await world();
		const t = await w.mk("t");
		// Same instant: the two events differ only by id.
		await updateTask(w.ctx, w.agent, t.id, { priority: "high" });
		await updateTask(w.ctx, w.agent, t.id, { priority: "urgent" });
		const [high, urgent] = await w.events(t.id, "priority");
		expect(high?.createdAt).toBe(urgent?.createdAt);
		expect(await undoSession(w.ctx, w.agent, "S1")).toEqual({
			undone: 2,
			skipped: [],
		});
		expect((await w.row(t.id)).priority).toBe("none");
		const sources = (await w.undoRows())
			.sort((a, b) => (a.id < b.id ? -1 : 1))
			.map((e) => (JSON.parse(e.data) as { undoOf: string }).undoOf);
		expect(sources).toEqual([urgent?.id, high?.id]);
	});

	it("a listener that throws in recordTaskEvents leaves tasks and task_events as they were", async () => {
		const w = await world();
		const t = await w.mk("t");
		const u = await w.mk("u");
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, {
			title: "nuevo",
			addAssigneeIds: [w.bob.id],
		});
		await updateTask(w.ctx, w.agent, u.id, { priority: "low" });
		const before = await w.tables();
		w.ctx.batches.length = 0;
		w.ctx.hooks.taskEvents = [
			async () => {
				throw new Error("listener down");
			},
		];
		const err = await rejection(undoSession(w.ctx, w.agent, "S1"));
		expect(err?.message).toBe("listener down");
		expect(await w.tables()).toEqual(before);
		expect(w.ctx.batches).toEqual([]);
	});

	it("one commit and one live batch; the undone_by guard rolls everything back", async () => {
		const w = await world();
		const t = await w.mk("t");
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, { priority: "high" });
		await updateTask(w.ctx, w.agent, t.id, { title: "nuevo" });
		const before = await w.tables();
		w.ctx.batches.length = 0;
		// Someone marks the session's events as undone in the same transaction.
		w.ctx.hooks.taskEvents = [
			async (a) => {
				await a.tx
					.update(taskEvents)
					.set({ undoneBy: "otro" })
					.where(eq(taskEvents.agentSessionId, "S1"));
			},
		];
		const err = await rejection(undoSession(w.ctx, w.agent, "S1"));
		expect([err?.code, err?.message]).toEqual([
			"conflict",
			"Ese cambio ya se deshizo; inténtalo de nuevo",
		]);
		expect(await w.tables()).toEqual(before);
		expect(w.ctx.batches).toEqual([]);
		w.ctx.hooks.taskEvents = [];
		expect((await undoSession(w.ctx, w.agent, "S1")).undone).toBe(2);
		expect(w.ctx.batches).toHaveLength(1);
	});
});

describe("undoSession by sets: the accepted differences", () => {
	it("every instant the undo writes is one, with a clock that moves on every read", async () => {
		const w = await world();
		const t = await w.mk("t");
		const u = await w.mk("u");
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, { priority: "high", title: "T" });
		await updateTask(w.ctx, w.agent, u.id, {
			addAssigneeIds: [w.bob.id],
			dueDate: "2026-05-01",
		});
		await updateTask(w.ctx, w.agent, u.id, { removeAssigneeIds: [w.bob.id] });
		let clock = w.ctx.now() + 1000;
		w.ctx.now = () => {
			clock += 1;
			return clock;
		};
		w.ctx.batches.length = 0;
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out.skipped).toEqual([]);
		const instants = new Set<number>();
		for (const e of await w.undoRows()) instants.add(e.createdAt);
		for (const id of [t.id, u.id]) instants.add((await w.row(id)).updatedAt);
		for (const a of await w.ctx.db.select().from(taskAssignees))
			instants.add(a.createdAt);
		for (const { event } of w.ctx.batches.flat())
			if ("at" in event) instants.add(event.at);
		expect(instants.size).toBe(1);
	});

	it("extension listeners hear the whole undo in one call (taskEvents and afterCommit)", async () => {
		const w = await world();
		const t = await w.mk("t");
		const u = await w.mk("u");
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, { priority: "high" });
		await updateTask(w.ctx, w.agent, u.id, { title: "nuevo" });
		await updateTask(w.ctx, w.agent, t.id, { title: "otro" });
		const calls: number[] = [];
		const after: AfterCommitEvent[] = [];
		w.ctx.hooks.taskEvents = [
			async (a) => {
				calls.push(a.entries.length);
			},
		];
		w.ctx.hooks.afterCommit = [async (e) => void after.push(e)];
		expect((await undoSession(w.ctx, w.agent, "S1")).undone).toBe(3);
		await afterCommitIdle(w.ctx);
		expect(calls).toEqual([3]);
		expect(after).toHaveLength(1);
		expect(after[0]?.kind).toBe("task");
	});

	it("workspace webhooks: one task.updated per task with the changes joined, one task.status_changed", async () => {
		const w = await world();
		await createWebhook(w.ctx, as(w.ana.id), w.ws.id, {
			url: "https://hooks.example.com/pulso",
			events: [...WEBHOOK_EVENTS],
		});
		const t = await w.mk("t");
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, { priority: "high" });
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, { title: "nuevo" });
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, {
			statusId: w.status("En curso").id,
		});
		w.ctx.advance(10);
		await updateTask(w.ctx, w.agent, t.id, {
			statusId: w.status("Hecho").id,
		});
		const known = new Set(
			(await w.ctx.db.select().from(webhookEventDeliveries)).map((d) => d.id),
		);
		expect((await undoSession(w.ctx, w.agent, "S1")).undone).toBe(4);
		const made = (await w.ctx.db.select().from(webhookEventDeliveries)).filter(
			(d) => !known.has(d.id) && d.taskId === t.id,
		);
		const updated = made.filter((d) => d.event === "task.updated");
		expect(updated).toHaveLength(1);
		expect(
			(JSON.parse(updated[0]?.changes ?? "[]") as string[]).sort(),
		).toEqual(["priority", "status", "title"]);
		expect(made.filter((d) => d.event === "task.status_changed")).toHaveLength(
			1,
		);
	});
});
