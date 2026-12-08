import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	taskAssignees,
	taskEvents,
	tasks,
	webhookDeliveries,
} from "../db/schema";
import {
	makeAgentWebhook,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createAgent } from "./agents";
import { myQueue } from "./agentWork";
import { createTask, updateTask } from "./tasks";
import { undoEvent, undoSession } from "./undo";

const tokenActor = (
	userId: string,
	workspaceId: string,
	sessionId: string | undefined = "S1",
	over: Partial<NonNullable<Extract<Actor, { kind: "user" }>["token"]>> = {},
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	...(sessionId ? { agentSessionId: sessionId } : {}),
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "laptop",
		...over,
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
	const row = async (id: string) => {
		const [r] = await w.ctx.db.select().from(tasks).where(eq(tasks.id, id));
		if (!r) throw new Error("no task");
		return r;
	};
	const events = async (taskId: string, kind: string) =>
		(
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, taskId))
		)
			.filter((e) => e.kind === kind && !e.data.includes("undoOf"))
			.sort((a, b) => (a.id < b.id ? -1 : 1));
	return { ...w, agent, mk, row, events };
}

describe("I1: who may undo", () => {
	it("an agent token cannot undo a person's creation (no way around the delete ban)", async () => {
		const w = await world();
		const made = await createTask(w.ctx, as(w.ana.id), {
			projectId: w.project.id,
			title: "From Ana",
		});
		const [ev] = await w.events(made.id, "created");
		expect(await undoEvent(w.ctx, w.agent, ev?.id ?? "")).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect((await w.row(made.id)).deletedAt).toBeNull();
		// Even the owner: a change made on the web is not an agent change.
		expect(await undoEvent(w.ctx, as(w.ana.id), ev?.id ?? "")).toEqual({
			undone: false,
			reason: "not_undoable",
		});
	});

	it("a token undoes only what that same token did, not another token of the same person", async () => {
		const w = await world();
		const t = await w.mk("t");
		const other = tokenActor(w.ana.id, w.ws.id, "S2", { id: "tok-2" });
		await updateTask(w.ctx, other, t.id, { priority: "high" });
		const [ev] = await w.events(t.id, "priority");
		expect((await undoEvent(w.ctx, w.agent, ev?.id ?? "")).reason).toBe(
			"forbidden",
		);
		expect((await undoEvent(w.ctx, other, ev?.id ?? "")).undone).toBe(true);
	});

	it("a workspace admin may undo another person's token change; a plain member may not", async () => {
		const w = await world();
		const t = await w.mk("t");
		const bobTok = tokenActor(w.bob.id, w.ws.id, "SB", { id: "tok-b" });
		await updateTask(w.ctx, bobTok, t.id, { priority: "high" });
		const [ev] = await w.events(t.id, "priority");
		const carol = await seedUser(w.ctx, { name: "Carol" });
		await seedMembership(w.ctx, { workspaceId: w.ws.id, userId: carol.id });
		expect((await undoEvent(w.ctx, as(carol.id), ev?.id ?? "")).reason).toBe(
			"forbidden",
		);
		expect((await undoEvent(w.ctx, as(w.ana.id), ev?.id ?? "")).undone).toBe(
			true,
		);
	});
});

describe("I2: a session undo is scoped", () => {
	it("two actors sharing a session id do not undo each other", async () => {
		const w = await world();
		const a = await w.mk("a");
		const b = await w.mk("b");
		const bobTok = tokenActor(w.bob.id, w.ws.id, "S1", { id: "tok-b" });
		await updateTask(w.ctx, w.agent, a.id, { priority: "high" });
		await updateTask(w.ctx, bobTok, b.id, { priority: "high" });
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({ undone: 1, skipped: [] });
		expect((await w.row(a.id)).priority).toBe("none");
		expect((await w.row(b.id)).priority).toBe("high");
		// The admin undoing from the web gets the owner of the oldest event only.
		const admin = await undoSession(w.ctx, as(w.ana.id), "S1");
		expect(admin).toEqual({ undone: 0, skipped: [] });
		expect((await w.row(b.id)).priority).toBe("high");
	});

	it("a token undoes only events of that same token; the owner on the web undoes all", async () => {
		const w = await world();
		const a = await w.mk("a");
		const b = await w.mk("b");
		const second = tokenActor(w.ana.id, w.ws.id, "S1", { id: "tok-2" });
		await updateTask(w.ctx, w.agent, a.id, { priority: "high" });
		w.ctx.advance(5);
		await updateTask(w.ctx, second, b.id, { priority: "high" });
		expect(await undoSession(w.ctx, w.agent, "S1")).toEqual({
			undone: 1,
			skipped: [],
		});
		expect((await w.row(b.id)).priority).toBe("high");
		expect((await undoSession(w.ctx, as(w.ana.id), "S1")).undone).toBe(1);
		expect((await w.row(b.id)).priority).toBe("none");
	});

	it("only events of one workspace: the one of the oldest event", async () => {
		const w = await world();
		const ws2 = await seedWorkspace(w.ctx, { slug: "other-ws" });
		await seedMembership(w.ctx, {
			workspaceId: ws2.id,
			userId: w.ana.id,
			role: "admin",
		});
		const p2 = (await seedProject(w.ctx, { workspaceId: ws2.id, key: "ZZZ" }))
			.project;
		const st2 = await w.ctx.db.query.statuses.findFirst({
			where: (s, { eq: e }) => e(s.projectId, p2.id),
		});
		const t1 = await w.mk("one");
		const t2 = await seedTask(w.ctx, {
			projectId: p2.id,
			statusId: st2?.id ?? "",
		});
		await updateTask(w.ctx, w.agent, t1.id, { priority: "high" });
		w.ctx.advance(5);
		await updateTask(w.ctx, tokenActor(w.ana.id, ws2.id), t2.id, {
			priority: "high",
		});
		expect(await undoSession(w.ctx, as(w.ana.id), "S1")).toEqual({
			undone: 1,
			skipped: [],
		});
		expect((await w.row(t2.id)).priority).toBe("high");
	});

	it("says nothing about events on tasks the undoer cannot see", async () => {
		const w = await world();
		const secret = (
			await seedProject(w.ctx, {
				workspaceId: w.ws.id,
				key: "SEC",
				visibility: "restricted",
			})
		).project;
		const st = await w.ctx.db.query.statuses.findFirst({
			where: (s, { eq: e }) => e(s.projectId, secret.id),
		});
		const hidden = await seedTask(w.ctx, {
			projectId: secret.id,
			statusId: st?.id ?? "",
		});
		const open = await w.mk("open");
		await updateTask(w.ctx, w.agent, hidden.id, { priority: "high" });
		w.ctx.advance(5);
		await updateTask(w.ctx, w.agent, open.id, { priority: "high" });
		const limited = tokenActor(w.ana.id, w.ws.id, "S1", {
			projectIds: [w.project.id],
		});
		const out = await undoSession(w.ctx, limited, "S1");
		expect(out).toEqual({ undone: 1, skipped: [] });
		expect((await w.row(hidden.id)).priority).toBe("high");
	});

	it("refuses a session of more than 500 events and asks to undo by event", async () => {
		const w = await world();
		const t = await w.mk("big");
		const rows = Array.from({ length: 501 }, (_, i) => ({
			id: `e-${String(i).padStart(4, "0")}`,
			taskId: t.id,
			actorId: w.ana.id,
			via: "mcp",
			tokenId: "tok-1",
			agentSessionId: "BIG",
			kind: "priority",
			data: '{"from":"none","to":"high"}',
			createdAt: 1000 + i,
		}));
		await w.ctx.db.insert(taskEvents).values(rows);
		const e = await rejection(
			undoSession(w.ctx, tokenActor(w.ana.id, w.ws.id, "BIG"), "BIG"),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details).toMatchObject({ field: "sessionId", max: 500 });
	});

	it("a 40-event session with 3 conflicts undoes 37 and skips exactly those 3", async () => {
		const w = await world();
		const ids: string[] = [];
		for (let i = 0; i < 40; i++) {
			const t = await w.mk(`t${i}`);
			ids.push(t.id);
			w.ctx.advance(2);
			await updateTask(w.ctx, w.agent, t.id, { priority: "high" });
		}
		const clash = [3, 17, 31];
		for (const i of clash)
			await updateTask(w.ctx, as(w.bob.id), ids[i] ?? "", { priority: "low" });
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out.undone).toBe(37);
		expect(out.skipped).toHaveLength(3);
		expect(new Set(out.skipped.map((s) => s.reason))).toEqual(
			new Set(["changed_since"]),
		);
		for (const [i, id] of ids.entries())
			expect((await w.row(id)).priority).toBe(
				clash.includes(i) ? "low" : "none",
			);
	});
});

describe("I3: description merge never touches undo history", () => {
	it("X -> Y, undo, Z: undoing Z restores X and the earlier history is intact", async () => {
		const w = await world();
		const t = await w.mk("t", { description: "X" });
		await updateTask(w.ctx, w.agent, t.id, { description: "Y" });
		const [e1] = await w.events(t.id, "description");
		await undoEvent(w.ctx, w.agent, e1?.id ?? "");
		w.ctx.advance(2 * 60_000);
		await updateTask(w.ctx, w.agent, t.id, { description: "Z" });
		const all = (
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, t.id))
		).filter((e) => e.kind === "description");
		expect(all).toHaveLength(3);
		const u1 = all.find((e) => e.data.includes("undoOf"));
		expect(JSON.parse(u1?.data ?? "{}")).toEqual({
			from: "Y",
			to: "X",
			undoOf: e1?.id,
		});
		const z = all.find((e) => JSON.parse(e.data).to === "Z");
		expect(JSON.parse(z?.data ?? "{}")).toEqual({ from: "X", to: "Z" });
		expect((await undoEvent(w.ctx, w.agent, z?.id ?? "")).undone).toBe(true);
		expect((await w.row(t.id)).description).toBe("X");
	});

	it("back to the same value after an undo does not delete the undone event", async () => {
		const w = await world();
		const t = await w.mk("t", { description: "X" });
		await updateTask(w.ctx, w.agent, t.id, { description: "Y" });
		const [e1] = await w.events(t.id, "description");
		await undoEvent(w.ctx, w.agent, e1?.id ?? "");
		await updateTask(w.ctx, w.agent, t.id, { description: "Y" });
		const [after] = await w.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.id, e1?.id ?? ""));
		expect(after?.undoneBy).toBeTruthy();
		const kinds = (
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, t.id))
		).filter((e) => e.kind === "description");
		expect(kinds).toHaveLength(3);
	});
});

describe("I4: the events of one call revert together", () => {
	it("removing the primary assignee: undoing either event brings both back", async () => {
		const w = await world();
		const t = await w.mk("t");
		await w.ctx.db
			.insert(taskAssignees)
			.values({ taskId: t.id, userId: w.bob.id, createdAt: 1 });
		await w.ctx.db
			.update(tasks)
			.set({ primaryAssigneeId: w.bob.id })
			.where(eq(tasks.id, t.id));
		await updateTask(w.ctx, w.agent, t.id, { removeAssigneeIds: [w.bob.id] });
		const [prim] = await w.events(t.id, "primary_assignee");
		expect(await undoEvent(w.ctx, w.agent, prim?.id ?? "")).toEqual({
			undone: true,
		});
		const r = await w.row(t.id);
		expect(r.primaryAssigneeId).toBe(w.bob.id);
		expect(
			(await w.ctx.db.select().from(taskAssignees)).map((a) => a.userId),
		).toEqual([w.bob.id]);
		const [rem] = await w.events(t.id, "assignee_removed");
		expect(
			(
				await w.ctx.db
					.select()
					.from(taskEvents)
					.where(eq(taskEvents.id, rem?.id ?? ""))
			)[0]?.undoneBy,
		).toBeTruthy();
	});

	it("adding a primary assignee: undo takes both back", async () => {
		const w = await world();
		const t = await w.mk("t");
		await updateTask(w.ctx, w.agent, t.id, {
			addAssigneeIds: [w.bob.id],
			primaryAssigneeId: w.bob.id,
		});
		const [added] = await w.events(t.id, "assignee_added");
		expect((await undoEvent(w.ctx, w.agent, added?.id ?? "")).undone).toBe(
			true,
		);
		expect((await w.row(t.id)).primaryAssigneeId).toBeNull();
		expect(await w.ctx.db.select().from(taskAssignees)).toHaveLength(0);
	});

	it("start and due dates moved together come back together", async () => {
		const w = await world();
		const t = await w.mk("t", {
			startDate: "2026-03-01",
			dueDate: "2026-03-05",
		});
		await updateTask(w.ctx, w.agent, t.id, {
			startDate: "2026-03-20",
			dueDate: "2026-03-25",
		});
		const [due] = await w.events(t.id, "due_date");
		expect((await undoEvent(w.ctx, w.agent, due?.id ?? "")).undone).toBe(true);
		const r = await w.row(t.id);
		expect([r.startDate, r.dueDate]).toEqual(["2026-03-01", "2026-03-05"]);
	});

	it("is all or nothing: if one member clashed, none is reverted", async () => {
		const w = await world();
		const t = await w.mk("d", {
			startDate: "2026-03-01",
			dueDate: "2026-03-05",
		});
		await updateTask(w.ctx, w.agent, t.id, {
			startDate: "2026-03-20",
			dueDate: "2026-03-25",
		});
		await updateTask(w.ctx, as(w.bob.id), t.id, { dueDate: "2026-03-30" });
		const [start] = await w.events(t.id, "start_date");
		expect(await undoEvent(w.ctx, w.agent, start?.id ?? "")).toEqual({
			undone: false,
			reason: "changed_since",
		});
		const r = await w.row(t.id);
		expect([r.startDate, r.dueDate]).toEqual(["2026-03-20", "2026-03-30"]);
		expect(
			(await w.events(t.id, "start_date")).every((e) => e.undoneBy === null),
		).toBe(true);
	});

	it("a session with such a pair reports both members when they clash", async () => {
		const w = await world();
		const t = await w.mk("d", {
			startDate: "2026-03-01",
			dueDate: "2026-03-05",
		});
		await updateTask(w.ctx, w.agent, t.id, {
			startDate: "2026-03-20",
			dueDate: "2026-03-25",
		});
		await updateTask(w.ctx, as(w.bob.id), t.id, { dueDate: "2026-03-30" });
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out.undone).toBe(0);
		expect(out.skipped).toHaveLength(2);
		expect((await w.row(t.id)).startDate).toBe("2026-03-20");
	});
});

describe("minors", () => {
	it("M6: undoing a creation is refused while someone else's sub-task hangs under it", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "Parent",
		});
		await createTask(w.ctx, as(w.bob.id), {
			projectId: w.project.id,
			title: "Child",
			parentId: made.id,
		});
		const [ev] = await w.events(made.id, "created");
		expect((await undoEvent(w.ctx, w.agent, ev?.id ?? "")).reason).toBe(
			"changed_since",
		);
		expect((await w.row(made.id)).deletedAt).toBeNull();
	});

	it("M7: undoing a parent change announces the old and the new parent", async () => {
		const w = await world();
		const p1 = await w.mk("p1");
		const p2 = await w.mk("p2");
		const child = await w.mk("child", { parentId: p1.id });
		await updateTask(w.ctx, w.agent, child.id, { parentId: p2.id });
		const [ev] = await w.events(child.id, "parent");
		w.ctx.published.length = 0;
		await undoEvent(w.ctx, w.agent, ev?.id ?? "");
		const announced = w.ctx.published.flatMap((p) =>
			p.event.type === "task" ? [p.event.taskId] : [],
		);
		expect(announced).toEqual(expect.arrayContaining([p1.id, p2.id, child.id]));
	});

	it("M9: undoing an assignment or a creation cancels the pending wake-up", async () => {
		const w = await world();
		const bot = await createAgent(
			w.ctx,
			{ kind: "user", userId: w.ana.id, via: "web", sessionId: "s" },
			{ workspaceId: w.ws.id, name: "Bot" },
		);
		await makeAgentWebhook(w.ctx, { userId: bot.id });
		const t = await w.mk("t");
		await updateTask(w.ctx, w.agent, t.id, { addAssigneeIds: [bot.id] });
		expect(await w.ctx.db.select().from(webhookDeliveries)).toHaveLength(1);
		const [ev] = await w.events(t.id, "assignee_added");
		await undoEvent(w.ctx, w.agent, ev?.id ?? "");
		expect(await w.ctx.db.select().from(webhookDeliveries)).toHaveLength(0);
		const made = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "Nueva",
			assigneeIds: [bot.id],
		});
		expect(await w.ctx.db.select().from(webhookDeliveries)).toHaveLength(1);
		const [created] = await w.events(made.id, "created");
		await undoEvent(w.ctx, w.agent, created?.id ?? "");
		expect(await w.ctx.db.select().from(webhookDeliveries)).toHaveLength(0);
	});

	it("M1: the queue cursor is a keyset, so closing page 1 does not skip tasks", async () => {
		const w = await world();
		const ids: string[] = [];
		for (let i = 0; i < 5; i++) {
			const t = await w.mk(`q${i}`, { priority: "high" });
			ids.push(t.id);
			await w.ctx.db
				.insert(taskAssignees)
				.values({ taskId: t.id, userId: w.ana.id, createdAt: 1 });
		}
		const first = await myQueue(w.ctx, as(w.ana.id), w.ws.id, { limit: 2 });
		for (const t of first.items)
			await updateTask(w.ctx, as(w.ana.id), t.id, {
				statusId: w.status("Hecho").id,
			});
		const second = await myQueue(w.ctx, as(w.ana.id), w.ws.id, {
			limit: 2,
			cursor: first.nextCursor ?? "",
		});
		const expected = [...ids]
			.sort()
			.filter((id) => !first.items.some((t) => t.id === id));
		expect(second.items.map((t) => t.id)).toEqual(expected.slice(0, 2));
	});
});

describe("M8: a session undo asked for a workspace", () => {
	it("refuses (not_found) a session whose events are in another workspace, and works for its own", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		await seedMembership(w.ctx, {
			workspaceId: other.id,
			userId: w.ana.id,
			role: "admin",
		});
		const a = await w.mk("a");
		await updateTask(w.ctx, w.agent, a.id, { priority: "high" });
		const wrong = await rejection(
			undoSession(w.ctx, as(w.ana.id), "S1", other.id),
		);
		expect(wrong).toMatchObject({ code: "not_found" });
		expect((await w.row(a.id)).priority).toBe("high");
		const right = await undoSession(w.ctx, as(w.ana.id), "S1", w.ws.id);
		expect(right.undone).toBe(1);
		expect((await w.row(a.id)).priority).toBe("none");
	});
});
