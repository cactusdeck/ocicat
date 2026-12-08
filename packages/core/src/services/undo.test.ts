import { REACTIONS } from "@cactusdeck/pulso-shared";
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
} from "../db/schema";
import {
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createAgent } from "./agents";
import { createComment, setReaction, updateComment } from "./comments";
import { addRelation, removeRelation } from "./relations";
import { createStatus, deleteStatus } from "./statuses";
import { createTask, deleteTask, restoreTask, updateTask } from "./tasks";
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
	const carol = await seedUser(w.ctx, { name: "Carol" });
	await seedMembership(w.ctx, { workspaceId: w.ws.id, userId: carol.id });
	const agent = tokenActor(w.ana.id, w.ws.id);
	const t = await seedTask(w.ctx, {
		projectId: w.project.id,
		statusId: w.status("Por hacer").id,
		title: "Original",
		description: "desc 0",
	});
	const other = await seedTask(w.ctx, {
		projectId: w.project.id,
		statusId: w.status("Por hacer").id,
		title: "Another",
	});
	const label = await seedLabel(w.ctx, { workspaceId: w.ws.id, name: "bug" });
	const label2 = await seedLabel(w.ctx, { workspaceId: w.ws.id, name: "ux" });
	const eventOf = async (taskId: string, kind: string, n = 0) => {
		const rows = (
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(and(eq(taskEvents.taskId, taskId), eq(taskEvents.kind, kind)))
				.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
		).filter((e) => !e.data.includes("undoOf"));
		const row = rows[n];
		if (!row) throw new Error(`no ${kind} event`);
		return row;
	};
	const row = async (id: string) => {
		const [r] = await w.ctx.db.select().from(tasks).where(eq(tasks.id, id));
		if (!r) throw new Error("no task");
		return r;
	};
	const assignees = async (id: string) =>
		(
			await w.ctx.db
				.select()
				.from(taskAssignees)
				.where(eq(taskAssignees.taskId, id))
		)
			.map((r) => r.userId)
			.sort();
	const labelsOf = async (id: string) =>
		(await w.ctx.db.select().from(taskLabels).where(eq(taskLabels.taskId, id)))
			.map((r) => r.labelId)
			.sort();
	return {
		...w,
		carol,
		agent,
		t,
		other,
		label,
		label2,
		eventOf,
		row,
		assignees,
		labelsOf,
	};
}

type W = Awaited<ReturnType<typeof world>>;

interface Case {
	kind: string;
	/** Performs the change as the agent; returns the task whose event is undone. */
	change(w: W): Promise<string>;
	/** Someone else changes the same thing afterwards. */
	interfere(w: W, taskId: string): Promise<void>;
	/** True when the task is back to how it was before `change`. */
	restored(w: W, taskId: string): Promise<boolean>;
}

const cases: Case[] = [
	{
		kind: "title",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { title: "Nuevo" });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { title: "De Bob" });
		},
		restored: async (w, id) => (await w.row(id)).title === "Original",
	},
	{
		kind: "description",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { description: "desc 1" });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { description: "of bob" });
		},
		restored: async (w, id) => (await w.row(id)).description === "desc 0",
	},
	{
		kind: "status",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, {
				statusId: w.status("Hecho").id,
			});
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, {
				statusId: w.status("En curso").id,
			});
		},
		restored: async (w, id) => {
			const r = await w.row(id);
			return r.statusId === w.status("Por hacer").id && r.completedAt === null;
		},
	},
	{
		kind: "priority",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { priority: "urgent" });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { priority: "low" });
		},
		restored: async (w, id) => (await w.row(id)).priority === "none",
	},
	{
		kind: "estimate",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { estimate: 5 });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { estimate: 8 });
		},
		restored: async (w, id) => (await w.row(id)).estimate === null,
	},
	{
		kind: "start_date",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { startDate: "2026-03-01" });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { startDate: "2026-03-02" });
		},
		restored: async (w, id) => (await w.row(id)).startDate === null,
	},
	{
		kind: "due_date",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { dueDate: "2026-04-01" });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { dueDate: null });
		},
		restored: async (w, id) => (await w.row(id)).dueDate === null,
	},
	{
		kind: "parent",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { parentId: w.other.id });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { parentId: null });
		},
		restored: async (w, id) => (await w.row(id)).parentId === null,
	},
	{
		kind: "type",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { type: "bug" });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { type: "story" });
		},
		restored: async (w, id) => (await w.row(id)).type === "task",
	},
	{
		kind: "epic",
		change: async (w) => {
			const epic = await createTask(w.ctx, as(w.ana.id), {
				projectId: w.project.id,
				title: "Épica",
				type: "epic",
			});
			await updateTask(w.ctx, w.agent, w.t.id, { epicId: epic.id });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { epicId: null });
		},
		restored: async (w, id) => (await w.row(id)).epicId === null,
	},
	{
		kind: "primary_assignee",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, {
				addAssigneeIds: [w.bob.id],
				primaryAssigneeId: w.bob.id,
			});
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, {
				addAssigneeIds: [w.carol.id],
				primaryAssigneeId: w.carol.id,
			});
		},
		restored: async (w, id) => (await w.row(id)).primaryAssigneeId === null,
	},
	{
		kind: "assignee_added",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { addAssigneeIds: [w.bob.id] });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.carol.id), id, {
				removeAssigneeIds: [w.bob.id],
			});
		},
		restored: async (w, id) => (await w.assignees(id)).length === 0,
	},
	{
		kind: "assignee_removed",
		change: async (w) => {
			await w.ctx.db
				.insert(taskAssignees)
				.values({ taskId: w.t.id, userId: w.bob.id, createdAt: 1 });
			await updateTask(w.ctx, w.agent, w.t.id, {
				removeAssigneeIds: [w.bob.id],
			});
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.carol.id), id, {
				addAssigneeIds: [w.bob.id],
			});
		},
		restored: async (w, id) => (await w.assignees(id)).join() === w.bob.id,
	},
	{
		kind: "label_added",
		change: async (w) => {
			await updateTask(w.ctx, w.agent, w.t.id, { addLabelIds: [w.label.id] });
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, {
				removeLabelIds: [w.label.id],
			});
		},
		restored: async (w, id) => (await w.labelsOf(id)).length === 0,
	},
	{
		kind: "label_removed",
		change: async (w) => {
			await w.ctx.db
				.insert(taskLabels)
				.values({ taskId: w.t.id, labelId: w.label.id });
			await updateTask(w.ctx, w.agent, w.t.id, {
				removeLabelIds: [w.label.id],
			});
			return w.t.id;
		},
		interfere: async (w, id) => {
			await updateTask(w.ctx, as(w.bob.id), id, { addLabelIds: [w.label.id] });
		},
		restored: async (w, id) => (await w.labelsOf(id)).join() === w.label.id,
	},
	{
		kind: "relation_added",
		change: async (w) => {
			await addRelation(w.ctx, w.agent, w.t.id, {
				type: "blocks",
				taskId: w.other.id,
			});
			return w.t.id;
		},
		interfere: async (w) => {
			const [rel] = await w.ctx.db.select().from(taskRelations);
			await removeRelation(w.ctx, as(w.bob.id), rel?.id ?? "");
		},
		restored: async (w) =>
			(await w.ctx.db.select().from(taskRelations)).length === 0,
	},
	{
		kind: "relation_removed",
		change: async (w) => {
			const rel = await addRelation(w.ctx, as(w.bob.id), w.t.id, {
				type: "relates",
				taskId: w.other.id,
			});
			await removeRelation(w.ctx, w.agent, rel.id);
			return w.t.id;
		},
		interfere: async (w, id) => {
			await addRelation(w.ctx, as(w.bob.id), id, {
				type: "relates",
				taskId: w.other.id,
			});
		},
		restored: async (w) =>
			(await w.ctx.db.select().from(taskRelations)).length === 1,
	},
];

describe("undoEvent per kind: success", () => {
	for (const c of cases) {
		it(`undoes ${c.kind}: restores the previous value, marks the event, writes its own`, async () => {
			const w = await world();
			const taskId = await c.change(w);
			const ev = await w.eventOf(taskId, c.kind);
			expect(ev.undoneBy).toBeNull();
			w.ctx.published.length = 0;
			w.ctx.advance(1000);
			const out = await undoEvent(w.ctx, w.agent, ev.id);
			expect(out).toEqual({ undone: true });
			expect(await c.restored(w, taskId)).toBe(true);
			const [after] = await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.id, ev.id));
			expect(after?.undoneBy).toBeTruthy();
			const mine = (
				await w.ctx.db
					.select()
					.from(taskEvents)
					.where(eq(taskEvents.taskId, taskId))
			).filter((e) => e.data.includes(`"undoOf":"${ev.id}"`));
			expect(mine.length).toBeGreaterThan(0);
			expect(mine.map((e) => e.id)).toContain(after?.undoneBy);
			for (const e of mine)
				expect(e).toMatchObject({
					via: "mcp",
					tokenId: "tok-1",
					clientName: "Claude",
					agentSessionId: "S1",
				});
			expect(
				w.ctx.published.some(
					(p) => p.event.type === "task" && p.event.taskId === taskId,
				),
			).toBe(true);
			// One undo per event.
			const again = await undoEvent(w.ctx, w.agent, ev.id);
			expect(again).toEqual({ undone: false, reason: "not_undoable" });
		});
	}
});

describe("undoEvent per kind: changed_since", () => {
	for (const c of cases) {
		it(`leaves ${c.kind} alone when it changed afterwards`, async () => {
			const w = await world();
			const taskId = await c.change(w);
			const ev = await w.eventOf(taskId, c.kind);
			await c.interfere(w, taskId);
			const before = await w.ctx.db.select().from(taskEvents);
			const out = await undoEvent(w.ctx, w.agent, ev.id);
			expect(out).toEqual({ undone: false, reason: "changed_since" });
			const after = await w.ctx.db.select().from(taskEvents);
			const [still] = after.filter((e) => e.id === ev.id);
			expect(still?.undoneBy).toBeNull();
			expect(after.length).toBe(before.length);
		});
	}
});

describe("undoEvent: epic", () => {
	it("says not_undoable when the previous epic is gone, and restores it once it is back", async () => {
		const w = await world();
		const epic = await createTask(w.ctx, as(w.ana.id), {
			projectId: w.project.id,
			title: "Épica",
			type: "epic",
		});
		await updateTask(w.ctx, as(w.ana.id), w.t.id, { epicId: epic.id });
		await updateTask(w.ctx, w.agent, w.t.id, { epicId: null });
		const ev = await w.eventOf(w.t.id, "epic", 1);
		await deleteTask(w.ctx, as(w.ana.id), epic.id);
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect((await w.row(w.t.id)).epicId).toBeNull();
		await restoreTask(w.ctx, as(w.ana.id), epic.id);
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		expect((await w.row(w.t.id)).epicId).toBe(epic.id);
	});

	it("turns a task back into an epic when its old epic is in the trash", async () => {
		const w = await world();
		const epic = await createTask(w.ctx, as(w.ana.id), {
			projectId: w.project.id,
			title: "Épica",
			type: "epic",
		});
		await updateTask(w.ctx, w.agent, w.t.id, { type: "epic" });
		await updateTask(w.ctx, w.agent, w.t.id, { type: "task" });
		const ev = await w.eventOf(w.t.id, "type", 1);
		await updateTask(w.ctx, as(w.ana.id), w.t.id, { epicId: epic.id });
		await deleteTask(w.ctx, as(w.ana.id), epic.id);
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		const row = await w.row(w.t.id);
		expect([row.type, row.epicId]).toEqual(["epic", null]);
	});

	it("will not turn an epic back into a task while it has tasks", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { type: "epic" });
		const ev = await w.eventOf(w.t.id, "type");
		await updateTask(w.ctx, as(w.ana.id), w.other.id, { epicId: w.t.id });
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect((await w.row(w.t.id)).type).toBe("epic");
	});
});

describe("undoEvent: created and comment_added", () => {
	it("undoes a creation by soft-deleting the task, even with the delete ban on", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "Mine",
		});
		const ev = await w.eventOf(made.id, "created");
		// The ban applies to deleteTask for tokens...
		const banned = await rejection(deleteTask(w.ctx, w.agent, made.id));
		expect(banned?.code).toBe("forbidden");
		// ...but undo uses its own internal path.
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		expect((await w.row(made.id)).deletedAt).not.toBeNull();
		const restored = await restoreTask(w.ctx, as(w.ana.id), made.id);
		expect(restored.title).toBe("Mine");
	});

	it("changed_since when another actor touched the task after the creation", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "Mine",
		});
		await updateTask(w.ctx, as(w.bob.id), made.id, { priority: "high" });
		const ev = await w.eventOf(made.id, "created");
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "changed_since",
		});
		expect((await w.row(made.id)).deletedAt).toBeNull();
	});

	it("changed_since when another person commented after the creation", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "Mine",
		});
		await createComment(w.ctx, as(w.bob.id), made.id, { body: "hello" });
		const ev = await w.eventOf(made.id, "created");
		expect((await undoEvent(w.ctx, w.agent, ev.id)).reason).toBe(
			"changed_since",
		);
	});

	it("an agent's own later edits do not block undoing its creation", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.agent, {
			projectId: w.project.id,
			title: "Mine",
		});
		await updateTask(w.ctx, w.agent, made.id, { priority: "high" });
		const ev = await w.eventOf(made.id, "created");
		expect((await undoEvent(w.ctx, w.agent, ev.id)).undone).toBe(true);
	});

	it("undoes a comment by deleting it", async () => {
		const w = await world();
		const c = await createComment(w.ctx, w.agent, w.t.id, { body: "hello" });
		const ev = await w.eventOf(w.t.id, "comment_added");
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		expect(await w.ctx.db.select().from(comments)).toHaveLength(0);
		const rows = (await w.ctx.db.select().from(taskEvents)).filter(
			(e) => e.kind === "comment_removed",
		);
		expect(rows).toHaveLength(1);
		expect(JSON.parse(rows[0]?.data ?? "{}")).toMatchObject({
			commentId: c.id,
			undoOf: ev.id,
		});
	});

	it("changed_since for a comment that was edited, reacted to, or already deleted", async () => {
		const w = await world();
		const edited = await createComment(w.ctx, w.agent, w.t.id, { body: "a" });
		await updateComment(w.ctx, w.agent, edited.id, { body: "a2" });
		const reacted = await createComment(w.ctx, w.agent, w.t.id, { body: "b" });
		await setReaction(
			w.ctx,
			as(w.bob.id),
			reacted.id,
			REACTIONS[0] ?? "👍",
			true,
		);
		const gone = await createComment(w.ctx, w.agent, w.t.id, { body: "c" });
		await w.ctx.db.delete(comments).where(eq(comments.id, gone.id));
		for (const n of [0, 1, 2]) {
			const ev = await w.eventOf(w.t.id, "comment_added", n);
			expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
				undone: false,
				reason: "changed_since",
			});
		}
		expect(await w.ctx.db.select().from(comments)).toHaveLength(2);
	});
});

describe("undoEvent: refusals", () => {
	it("undoing a status change out of a closed status restores the original completedAt, not the undo's instant", async () => {
		const w = await world();
		await updateTask(w.ctx, as(w.ana.id), w.t.id, {
			statusId: w.status("Hecho").id,
		});
		const original = (await w.row(w.t.id)).completedAt;
		expect(original).not.toBeNull();
		w.ctx.advance(60_000);
		await updateTask(w.ctx, w.agent, w.t.id, {
			statusId: w.status("En curso").id,
		});
		expect((await w.row(w.t.id)).completedAt).toBeNull();
		w.ctx.advance(60_000);
		const ev = await w.eventOf(w.t.id, "status", 1);
		expect((await undoEvent(w.ctx, w.agent, ev.id)).undone).toBe(true);
		const back = await w.row(w.t.id);
		expect(back.statusId).toBe(w.status("Hecho").id);
		expect(back.completedAt).toBe(original);
	});

	it("not_undoable: attachments, deleted, restored, undo events, and a status whose origin is gone", async () => {
		const w = await world();
		await deleteTask(w.ctx, as(w.ana.id), w.other.id);
		await restoreTask(w.ctx, as(w.ana.id), w.other.id);
		for (const kind of ["attachment_added", "attachment_removed"])
			await w.ctx.db.insert(taskEvents).values({
				id: `x-${kind}`,
				taskId: w.t.id,
				actorId: w.ana.id,
				via: "mcp",
				tokenId: "tok-1",
				kind,
				data: "{}",
				createdAt: w.ctx.now(),
			});
		for (const [taskId, kind] of [
			[w.other.id, "deleted"],
			[w.other.id, "restored"],
			[w.t.id, "attachment_added"],
			[w.t.id, "attachment_removed"],
		] as const) {
			const ev = await w.eventOf(taskId, kind);
			// `deleted` and `restored` were made on the web by their owner.
			const by = ev.tokenId === null ? as(w.ana.id) : w.agent;
			expect(await undoEvent(w.ctx, by, ev.id)).toEqual({
				undone: false,
				reason: "not_undoable",
			});
		}
		// An undo's own event is not undoable either (no ping-pong).
		await updateTask(w.ctx, w.agent, w.t.id, { priority: "high" });
		const ev = await w.eventOf(w.t.id, "priority");
		await undoEvent(w.ctx, w.agent, ev.id);
		const mine = (await w.ctx.db.select().from(taskEvents)).find((e) =>
			e.data.includes(`"undoOf":"${ev.id}"`),
		);
		expect(await undoEvent(w.ctx, w.agent, mine?.id ?? "")).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		// Status whose origin status was deleted.
		const extra = await createStatus(w.ctx, as(w.ana.id), w.project.id, {
			name: "Temporal",
			category: "started",
			color: "blue",
		});
		await updateTask(w.ctx, as(w.ana.id), w.t.id, { statusId: extra.id });
		await updateTask(w.ctx, w.agent, w.t.id, {
			statusId: w.status("Hecho").id,
		});
		const sEv = await w.eventOf(w.t.id, "status", 1);
		await deleteStatus(w.ctx, as(w.ana.id), extra.id, {
			replacementStatusId: w.status("En curso").id,
		});
		expect(await undoEvent(w.ctx, w.agent, sEv.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
	});

	it("forbidden for a read token or a reader; not_found for who cannot see the task", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { priority: "high" });
		const ev = await w.eventOf(w.t.id, "priority");
		const reader = tokenActor(w.ana.id, w.ws.id, "S2", { scope: "read" });
		expect(await undoEvent(w.ctx, reader, ev.id)).toEqual({
			undone: false,
			reason: "forbidden",
		});
		expect((await w.row(w.t.id)).priority).toBe("high");
		const hidden = tokenActor(w.ana.id, w.ws.id, "S2", { projectIds: ["x"] });
		expect((await rejection(undoEvent(w.ctx, hidden, ev.id)))?.code).toBe(
			"not_found",
		);
		const stranger = await seedUser(w.ctx, { name: "Zoe" });
		expect(
			(await rejection(undoEvent(w.ctx, as(stranger.id), ev.id)))?.code,
		).toBe("not_found");
		expect((await rejection(undoEvent(w.ctx, w.agent, "nope")))?.code).toBe(
			"not_found",
		);
	});

	it("the token's owner on the web and a workspace admin can undo; another member cannot", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { priority: "high" });
		const ev = await w.eventOf(w.t.id, "priority");
		expect(await undoEvent(w.ctx, as(w.bob.id), ev.id)).toEqual({
			undone: false,
			reason: "forbidden",
		});
		expect((await w.row(w.t.id)).priority).toBe("high");
		expect(await undoEvent(w.ctx, as(w.ana.id), ev.id)).toEqual({
			undone: true,
		});
		const own = (await w.ctx.db.select().from(taskEvents)).find((e) =>
			e.data.includes("undoOf"),
		);
		expect(own).toMatchObject({ via: "web", actorId: w.ana.id });
	});

	it("a deleted task is changed_since and rolls nothing", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { priority: "high" });
		const ev = await w.eventOf(w.t.id, "priority");
		await deleteTask(w.ctx, as(w.ana.id), w.t.id);
		expect((await undoEvent(w.ctx, w.agent, ev.id)).reason).toBe(
			"changed_since",
		);
	});

	it("assignee_removed whose person can no longer be assigned is changed_since", async () => {
		const w = await world();
		const agentRow = await createAgent(
			w.ctx,
			{ kind: "user", userId: w.ana.id, via: "web", sessionId: "s" },
			{ workspaceId: w.ws.id, name: "Bot" },
		);
		const restricted = (
			await seedProject(w.ctx, {
				workspaceId: w.ws.id,
				key: "SEC",
				visibility: "restricted",
			})
		).project;
		const st = await w.ctx.db.query.statuses.findFirst({
			where: (s, { eq: e }) => e(s.projectId, restricted.id),
		});
		const t2 = await seedTask(w.ctx, {
			projectId: restricted.id,
			statusId: st?.id ?? "",
		});
		await w.ctx.db
			.insert(taskAssignees)
			.values({ taskId: t2.id, userId: agentRow.id, createdAt: 1 });
		await updateTask(w.ctx, w.agent, t2.id, {
			removeAssigneeIds: [agentRow.id],
		});
		const ev = await w.eventOf(t2.id, "assignee_removed");
		expect((await undoEvent(w.ctx, w.agent, ev.id)).reason).toBe(
			"changed_since",
		);
	});
});

describe("undoSession", () => {
	async function sessionWorld() {
		const w = await world();
		const mk = async (title: string) =>
			(
				await seedTask(w.ctx, {
					projectId: w.project.id,
					statusId: w.status("Por hacer").id,
					title,
				})
			).id;
		const ids = [
			await mk("s1"),
			await mk("s2"),
			await mk("s3"),
			await mk("s4"),
			await mk("s5"),
		];
		return { ...w, ids };
	}

	it("undoes 5 changes where 1 clashes: 4 undone, 1 skipped with its reason", async () => {
		const w = await sessionWorld();
		for (const [i, id] of w.ids.entries()) {
			w.ctx.advance(10);
			await updateTask(w.ctx, w.agent, id, { priority: "high" });
			void i;
		}
		await updateTask(w.ctx, as(w.bob.id), w.ids[2] ?? "", { priority: "low" });
		const clash = await w.eventOf(w.ids[2] ?? "", "priority");
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out.undone).toBe(4);
		expect(out.skipped).toEqual([
			{ eventId: clash.id, reason: "changed_since" },
		]);
		for (const id of w.ids)
			expect((await w.row(id)).priority).toBe(id === w.ids[2] ? "low" : "none");
		// Running it again finds nothing left to undo except the skipped one.
		const again = await undoSession(w.ctx, w.agent, "S1");
		expect(again.undone).toBe(0);
		expect(again.skipped).toHaveLength(1);
	});

	it("goes newest to oldest so a chain on one task unwinds fully", async () => {
		const w = await sessionWorld();
		const id = w.ids[0] ?? "";
		w.ctx.advance(5);
		await updateTask(w.ctx, w.agent, id, { priority: "high" });
		w.ctx.advance(5);
		await updateTask(w.ctx, w.agent, id, { priority: "urgent" });
		w.ctx.advance(5);
		await updateTask(w.ctx, w.agent, id, { title: "Changed" });
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({ undone: 3, skipped: [] });
		const r = await w.row(id);
		expect([r.priority, r.title]).toEqual(["none", "s1"]);
		// Each undone event points at an undo event.
		const marked = (await w.ctx.db.select().from(taskEvents)).filter(
			(e) => e.undoneBy,
		);
		expect(marked).toHaveLength(3);
	});

	it("runs in one transaction: one commit, one batch of live events, newest first", async () => {
		const w = await sessionWorld();
		for (const id of w.ids.slice(0, 3)) {
			w.ctx.advance(10);
			await updateTask(w.ctx, w.agent, id, { priority: "high" });
		}
		w.ctx.batches.length = 0;
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out.undone).toBe(3);
		expect(w.ctx.batches).toHaveLength(1);
		const undoRows = (await w.ctx.db.select().from(taskEvents))
			.filter((e) => e.data.includes("undoOf"))
			.sort((a, b) => (a.id < b.id ? -1 : 1));
		const sources = undoRows.map(
			(e) => (JSON.parse(e.data) as { undoOf: string }).undoOf,
		);
		const original = (await w.ctx.db.select().from(taskEvents))
			.filter((e) => e.kind === "priority" && !e.data.includes("undoOf"))
			.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
			.map((e) => e.id);
		expect(sources).toEqual(original);
	});

	it("can be undone by the owner or a workspace admin, not by others", async () => {
		const w = await sessionWorld();
		await updateTask(w.ctx, w.agent, w.ids[0] ?? "", { priority: "high" });
		const bobTok = tokenActor(w.bob.id, w.ws.id, "S9");
		expect((await rejection(undoSession(w.ctx, bobTok, "S1")))?.code).toBe(
			"not_found",
		);
		expect(
			(await rejection(undoSession(w.ctx, as(w.bob.id), "S1")))?.code,
		).toBe("not_found");
		expect((await rejection(undoSession(w.ctx, w.agent, "nope")))?.code).toBe(
			"not_found",
		);
		// Admin (ana on the web) can undo a session of someone else.
		const bobWork = tokenActor(w.bob.id, w.ws.id, "SB");
		await updateTask(w.ctx, bobWork, w.ids[1] ?? "", { priority: "low" });
		expect(await undoSession(w.ctx, as(w.ana.id), "SB")).toEqual({
			undone: 1,
			skipped: [],
		});
		// The owner undoes theirs.
		expect((await undoSession(w.ctx, w.agent, "S1")).undone).toBe(1);
	});

	it("skips what the actor cannot write instead of undoing it", async () => {
		const w = await sessionWorld();
		await updateTask(w.ctx, w.agent, w.ids[0] ?? "", { priority: "high" });
		const reader = tokenActor(w.ana.id, w.ws.id, "S1", { scope: "read" });
		const out = await undoSession(w.ctx, reader, "S1");
		expect(out.undone).toBe(0);
		expect(out.skipped.map((s) => s.reason)).toEqual(["forbidden"]);
		expect((await w.row(w.ids[0] ?? "")).priority).toBe("high");
	});

	it("does not touch other sessions or events already undone", async () => {
		const w = await sessionWorld();
		await updateTask(w.ctx, w.agent, w.ids[0] ?? "", { priority: "high" });
		await updateTask(
			w.ctx,
			tokenActor(w.ana.id, w.ws.id, "S2"),
			w.ids[1] ?? "",
			{
				priority: "high",
			},
		);
		const first = await w.eventOf(w.ids[0] ?? "", "priority");
		await undoEvent(w.ctx, w.agent, first.id);
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({ undone: 0, skipped: [] });
		expect((await w.row(w.ids[1] ?? "")).priority).toBe("high");
	});
});

describe("UndoInput", () => {
	it("needs exactly one of eventId and sessionId", async () => {
		const { undo } = await import("./undo");
		const w = await world();
		for (const input of [{}, { eventId: "a", sessionId: "b" }]) {
			const e = await rejection(undo(w.ctx, w.agent, input));
			expect(e?.code).toBe("validation");
			expect(e?.details).toMatchObject({ field: "eventId" });
			expect(JSON.stringify(e?.details)).toContain("sessionId");
		}
		await updateTask(w.ctx, w.agent, w.t.id, { priority: "high" });
		const ev = await w.eventOf(w.t.id, "priority");
		expect(await undo(w.ctx, w.agent, { eventId: ev.id })).toEqual({
			undone: true,
		});
		await updateTask(w.ctx, w.agent, w.t.id, { priority: "low" });
		expect(await undo(w.ctx, w.agent, { sessionId: "S1" })).toMatchObject({
			undone: 1,
		});
	});
});

describe("final wave I3: a later change counts even when the value matches again", () => {
	interface Bounce {
		kind: string;
		/** The agent's change (A→B). */
		change(w: W): Promise<void>;
		/** Someone else's back-and-forth (B→A, then A→B again). */
		bounce(w: W): Promise<void>;
	}
	const bounces: Bounce[] = [
		{
			kind: "status",
			change: async (w) => {
				await updateTask(w.ctx, w.agent, w.t.id, {
					statusId: w.status("En curso").id,
				});
			},
			bounce: async (w) => {
				await updateTask(w.ctx, as(w.bob.id), w.t.id, {
					statusId: w.status("Por hacer").id,
				});
				w.ctx.advance(1000);
				await updateTask(w.ctx, as(w.bob.id), w.t.id, {
					statusId: w.status("En curso").id,
				});
			},
		},
		{
			kind: "title",
			change: async (w) => {
				await updateTask(w.ctx, w.agent, w.t.id, { title: "B" });
			},
			bounce: async (w) => {
				await updateTask(w.ctx, as(w.bob.id), w.t.id, { title: "Original" });
				w.ctx.advance(1000);
				await updateTask(w.ctx, as(w.bob.id), w.t.id, { title: "B" });
			},
		},
		{
			kind: "assignee_added",
			change: async (w) => {
				await updateTask(w.ctx, w.agent, w.t.id, {
					addAssigneeIds: [w.bob.id],
				});
			},
			bounce: async (w) => {
				await updateTask(w.ctx, as(w.carol.id), w.t.id, {
					removeAssigneeIds: [w.bob.id],
				});
				w.ctx.advance(1000);
				await updateTask(w.ctx, as(w.carol.id), w.t.id, {
					addAssigneeIds: [w.bob.id],
				});
			},
		},
		{
			kind: "label_added",
			change: async (w) => {
				await updateTask(w.ctx, w.agent, w.t.id, { addLabelIds: [w.label.id] });
			},
			bounce: async (w) => {
				await updateTask(w.ctx, as(w.bob.id), w.t.id, {
					removeLabelIds: [w.label.id],
				});
				w.ctx.advance(1000);
				await updateTask(w.ctx, as(w.bob.id), w.t.id, {
					addLabelIds: [w.label.id],
				});
			},
		},
	];

	for (const b of bounces)
		it(`${b.kind}: A→B by the agent, B→A→B by someone else is changed_since`, async () => {
			const w = await world();
			await b.change(w);
			const ev = await w.eventOf(w.t.id, b.kind);
			w.ctx.advance(1000);
			await b.bounce(w);
			const before = await w.row(w.t.id);
			const out = await undoEvent(w.ctx, w.agent, ev.id);
			expect(out).toEqual({ undone: false, reason: "changed_since" });
			expect(await w.row(w.t.id)).toEqual(before);
		});

	it("the agent's session with two status changes of its own still undoes entirely", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, {
			statusId: w.status("En curso").id,
		});
		w.ctx.advance(1000);
		await updateTask(w.ctx, w.agent, w.t.id, {
			statusId: w.status("Hecho").id,
		});
		const out = await undoSession(w.ctx, w.agent, "S1");
		expect(out).toEqual({ undone: 2, skipped: [] });
		expect((await w.row(w.t.id)).statusId).toBe(w.status("Por hacer").id);
	});

	it("a later change that was itself undone does not block", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { title: "B" });
		const first = await w.eventOf(w.t.id, "title");
		w.ctx.advance(1000);
		await updateTask(w.ctx, w.agent, w.t.id, { title: "C" });
		const second = await w.eventOf(w.t.id, "title", 1);
		w.ctx.advance(1000);
		expect(await undoEvent(w.ctx, w.agent, second.id)).toEqual({
			undone: true,
		});
		w.ctx.advance(1000);
		expect(await undoEvent(w.ctx, w.agent, first.id)).toEqual({ undone: true });
		expect((await w.row(w.t.id)).title).toBe("Original");
	});
});
