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
import {
	expectDefined,
	seedLabel,
	seedProject,
	seedTask,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { legacyUndoEvent, legacyUndoSession } from "../testing/undoLegacy";
import { createComment } from "./comments";
import { createCustomField } from "./customFields";
import { newOrderedId } from "./orderedId";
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
		expect([err?.code, err?.text?.es]).toEqual([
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

// History the services never write (a task cannot change project or
// workspace, a token belongs to one person, a comment has one creation
// event), crafted row by row. Each world is built twice: the frozen 807e7ab
// copy decides on one, the engine on the other, and both must give the answer
// the test states.
describe("undoSession by sets: crafted history, against the frozen 807e7ab copy", () => {
	type Undo = {
		session: typeof undoSession;
		event: typeof undoEvent;
	};
	const ENGINES: [string, Undo][] = [
		["807e7ab", { session: legacyUndoSession, event: legacyUndoEvent }],
		["sets", { session: undoSession, event: undoEvent }],
	];

	/** Writes one history row as `actor` would have, now. */
	async function crafted(
		w: Awaited<ReturnType<typeof world>>,
		actor: Actor,
		taskId: string,
		kind: string,
		data: Record<string, unknown>,
	): Promise<string> {
		const id = newOrderedId(w.ctx);
		const token = actor.kind === "user" ? actor.token : undefined;
		await w.ctx.db.insert(taskEvents).values({
			id,
			taskId,
			actorId: actor.kind === "user" ? actor.userId : null,
			via: actor.kind === "user" ? actor.via : "system",
			tokenId: token?.id ?? null,
			tokenName: token?.name ?? null,
			clientName: token?.clientName ?? null,
			agentSessionId:
				actor.kind === "user" ? (actor.agentSessionId ?? null) : null,
			kind,
			data: JSON.stringify(data),
			createdAt: w.ctx.now(),
		});
		return id;
	}

	it.each(ENGINES)(
		"%s: a status, field or parent of another project and a label of another workspace are not gone back to",
		async (_name, undo) => {
			const w = await world();
			const t = await w.mk("t", { startDate: null });
			const { project: p2, statuses: s2 } = await seedProject(w.ctx, {
				workspaceId: w.ws.id,
				key: "OTR",
			});
			const elsewhere = await seedTask(w.ctx, {
				projectId: p2.id,
				statusId: expectDefined(s2[0], "status").id,
				title: "allí",
			});
			const field = await createCustomField(w.ctx, as(w.ana.id), p2.id, {
				name: "Ajeno",
				kind: "text",
			});
			const ws2 = await seedWorkspace(w.ctx);
			const foreign = await seedLabel(w.ctx, { workspaceId: ws2.id });
			w.ctx.advance(10);
			const status = await crafted(w, w.agent, t.id, "status", {
				from: expectDefined(s2[0], "status").id,
				to: t.statusId,
			});
			const fieldEv = await crafted(w, w.agent, t.id, "field", {
				fieldId: field.id,
				name: "Ajeno",
				kind: "text",
				from: "antes",
				to: null,
			});
			const parent = await crafted(w, w.agent, t.id, "parent", {
				from: elsewhere.id,
				to: null,
			});
			const label = await crafted(w, w.agent, t.id, "label_removed", {
				labelId: foreign.id,
				name: "x",
			});
			const before = await w.tables();
			const out = await undo.session(w.ctx, w.agent, "S1");
			const name = new Map([
				[status, "status"],
				[fieldEv, "field"],
				[parent, "parent"],
				[label, "label"],
			]);
			expect({
				undone: out.undone,
				skipped: out.skipped.map((s) => [name.get(s.eventId), s.reason]),
			}).toEqual({
				undone: 0,
				skipped: [
					["label", "changed_since"],
					["parent", "changed_since"],
					["field", "not_undoable"],
					["status", "not_undoable"],
				],
			});
			expect(await w.tables()).toEqual(before);
		},
	);

	it.each(ENGINES)(
		"%s: a family groups only the events of the same person and token",
		async (_name, undo) => {
			const w = await world();
			const t = await w.mk("t", {
				startDate: "2026-02-01",
				dueDate: "2026-02-10",
			});
			w.ctx.advance(10);
			// Same instant, session and client: another person (crafted, a token
			// is one person's) and another token of the same person.
			const start = await crafted(w, w.agent, t.id, "start_date", {
				from: null,
				to: "2026-02-01",
			});
			await crafted(w, tokenActor(w.bob.id, w.ws.id), t.id, "due_date", {
				from: null,
				to: "2026-02-10",
			});
			const out = await undo.event(w.ctx, w.agent, start);
			expect(out).toEqual({ undone: true });
			const after = await w.row(t.id);
			expect([after.startDate, after.dueDate]).toEqual([null, "2026-02-10"]);

			const u = await w.mk("u", {
				startDate: "2026-03-01",
				dueDate: "2026-03-10",
			});
			w.ctx.advance(10);
			const start2 = await crafted(w, w.agent, u.id, "start_date", {
				from: null,
				to: "2026-03-01",
			});
			await crafted(
				w,
				tokenActor(w.ana.id, w.ws.id, "tok-2"),
				u.id,
				"due_date",
				{ from: null, to: "2026-03-10" },
			);
			expect(await undo.event(w.ctx, w.agent, start2)).toEqual({
				undone: true,
			});
			const u2 = await w.row(u.id);
			expect([u2.startDate, u2.dueDate]).toEqual([null, "2026-03-10"]);
		},
	);

	it.each(ENGINES)(
		"%s: a comment deleted earlier in the pass is changed_since; one by someone else is forbidden to a member",
		async (_name, undo) => {
			const w = await world();
			const t = await w.mk("t");
			const comment = await createComment(w.ctx, w.agent, t.id, {
				body: "hola",
			});
			const [first] = await w.events(t.id, "comment_added");
			w.ctx.advance(10);
			// A second creation event of the same comment, newer.
			await crafted(w, w.agent, t.id, "comment_added", {
				commentId: comment.id,
			});
			const out = await undo.session(w.ctx, w.agent, "S1");
			expect(out).toEqual({
				undone: 1,
				skipped: [
					{
						eventId: expectDefined(first, "first").id,
						reason: "changed_since",
					},
				],
			});
			expect(
				(await w.undoRows()).filter((e) => e.kind === "comment_removed"),
			).toHaveLength(1);
			expect(await w.ctx.db.select().from(comments)).toEqual([]);

			// Bob (a member) undoes with his token a creation of Ana's comment.
			const bobToken = tokenActor(w.bob.id, w.ws.id, "tok-b", "S2");
			const hers = await createComment(w.ctx, as(w.ana.id), t.id, {
				body: "de Ana",
			});
			w.ctx.advance(10);
			const ev = await crafted(w, bobToken, t.id, "comment_added", {
				commentId: hers.id,
			});
			expect(await undo.session(w.ctx, bobToken, "S2")).toEqual({
				undone: 0,
				skipped: [{ eventId: ev, reason: "forbidden" }],
			});
			expect((await w.ctx.db.select().from(comments)).map((c) => c.id)).toEqual(
				[hers.id],
			);
		},
	);
	it.each(ENGINES)(
		"%s: a text field cut in the middle of an emoji (a lone surrogate) is changed_since, and the rest is undone",
		async (_name, undo) => {
			const w = await world();
			const t = await w.mk("t");
			const field = await createCustomField(w.ctx, as(w.ana.id), w.project.id, {
				name: "Nota",
				kind: "text",
			});
			w.ctx.advance(10);
			// A client that cut a string in half: the value column keeps U+FFFD,
			// the history keeps the escape \ud83e (valid JSON for JS, not for
			// PostgreSQL's json).
			await updateTask(w.ctx, w.agent, t.id, {
				fields: { [field.id]: "corte \ud83e" },
			});
			w.ctx.advance(10);
			await updateTask(w.ctx, w.agent, t.id, { title: "nuevo" });
			const [cut] = await w.events(t.id, "field");
			expect(await undo.session(w.ctx, w.agent, "S1")).toEqual({
				undone: 1,
				skipped: [
					{ eventId: expectDefined(cut, "field").id, reason: "changed_since" },
				],
			});
			expect((await w.row(t.id)).title).toBe("t");
		},
	);
});
