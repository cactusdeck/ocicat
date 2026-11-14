import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { projects, type tasks, users } from "../db/schema";
import { seedTask } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { addAttachment, deleteAttachment } from "./attachments";
import {
	createComment,
	deleteComment,
	setReaction,
	updateComment,
} from "./comments";
import { addRelation, removeRelation } from "./relations";
import {
	createTask,
	deleteTask,
	moveTask,
	restoreTask,
	updateTask,
} from "./tasks";

// Every piece of content in the fixtures carries this word; no event may.
const SECRET = "Quokka";

async function world() {
	const s = await setupTasks();
	await s.ctx.db
		.update(users)
		.set({ name: `${SECRET} Ana` })
		.where(eq(users.id, s.ana.id));
	await s.ctx.db
		.update(users)
		.set({ name: `${SECRET} Bob` })
		.where(eq(users.id, s.bob.id));
	await s.ctx.db
		.update(projects)
		.set({ name: `${SECRET} Project` })
		.where(eq(projects.id, s.project.id));
	const todo = s.status("Por hacer").id;
	const done = s.status("Hecho").id;
	const seed = (over: Partial<typeof tasks.$inferInsert> = {}) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: todo,
			title: `${SECRET} title`,
			description: `${SECRET} description`,
			...over,
		});
	return { ...s, actor: as(s.ana.id) as Actor, todo, done, seed };
}
type World = Awaited<ReturnType<typeof world>>;

const events = (w: World): LiveEvent[] => w.ctx.published.map((i) => i.event);
const noLeak = (w: World) =>
	expect(JSON.stringify(w.ctx.published)).not.toContain(SECRET);

type Expected = Record<string, unknown>;
type Case = {
	name: string;
	run(w: World): Promise<unknown>;
	expected(w: World): Expected[];
};

const task = (op: string, id: string, n: number): Expected => ({
	type: "task",
	op,
	taskId: id,
	ref: `PUL-${n}`,
});

const CASES: Case[] = [
	{
		name: "createTask",
		run: async (w) => {
			await createTask(w.ctx, w.actor, {
				projectId: w.project.id,
				title: `${SECRET} title`,
				description: `${SECRET} description`,
			});
		},
		expected: () => [{ type: "task", op: "created", ref: "PUL-1" }],
	},
	{
		name: "createTask as a sub-task also updates the parent",
		run: async (w) => {
			const parent = await w.seed();
			await w.ctx.published.splice(0);
			await createTask(w.ctx, w.actor, {
				projectId: w.project.id,
				title: `${SECRET} sub`,
				parentId: parent.id,
			});
			(w as { parent?: typeof parent }).parent = parent;
		},
		expected: (w) => {
			const parent = (w as { parent?: { id: string } }).parent;
			return [
				{ type: "task", op: "created", ref: "PUL-2" },
				task("updated", parent?.id ?? "?", 1),
			];
		},
	},
	{
		name: "updateTask",
		run: async (w) => {
			const t = await w.seed();
			(w as { t?: typeof t }).t = t;
			await updateTask(w.ctx, w.actor, t.id, { title: `${SECRET} new` });
		},
		expected: (w) => [
			task("updated", (w as { t?: { id: string } }).t?.id ?? "?", 1),
		],
	},
	{
		name: "updateTask moving it under a parent updates task and parent",
		run: async (w) => {
			const parent = await w.seed();
			const t = await w.seed();
			Object.assign(w, { parent, t });
			await updateTask(w.ctx, w.actor, t.id, { parentId: parent.id });
		},
		expected: (w) => {
			const x = w as unknown as { parent: { id: string }; t: { id: string } };
			return [task("updated", x.t.id, 2), task("updated", x.parent.id, 1)];
		},
	},
	{
		name: "moveTask to another status",
		run: async (w) => {
			const t = await w.seed();
			Object.assign(w, { t });
			await moveTask(w.ctx, w.actor, t.id, { statusId: w.done });
		},
		expected: (w) => [
			task("moved", (w as unknown as { t: { id: string } }).t.id, 1),
		],
	},
	{
		name: "moveTask reordering inside a column",
		run: async (w) => {
			const a = await w.seed();
			const b = await w.seed();
			Object.assign(w, { a });
			await moveTask(w.ctx, w.actor, a.id, { afterTaskId: b.id });
		},
		expected: (w) => [
			task("moved", (w as unknown as { a: { id: string } }).a.id, 1),
		],
	},
	{
		name: "deleteTask",
		run: async (w) => {
			const t = await w.seed();
			Object.assign(w, { t });
			await deleteTask(w.ctx, w.actor, t.id);
		},
		expected: (w) => [
			task("deleted", (w as unknown as { t: { id: string } }).t.id, 1),
		],
	},
	{
		name: "restoreTask",
		run: async (w) => {
			const t = await w.seed({ deletedAt: 1 });
			Object.assign(w, { t });
			await restoreTask(w.ctx, w.actor, t.id);
		},
		expected: (w) => [
			task("restored", (w as unknown as { t: { id: string } }).t.id, 1),
		],
	},
	{
		name: "addRelation announces both tasks",
		run: async (w) => {
			const a = await w.seed();
			const b = await w.seed();
			Object.assign(w, { a, b });
			await addRelation(w.ctx, w.actor, a.id, { type: "blocks", taskId: b.id });
		},
		expected: (w) => {
			const x = w as unknown as { a: { id: string }; b: { id: string } };
			return [task("updated", x.a.id, 1), task("updated", x.b.id, 2)];
		},
	},
	{
		name: "removeRelation announces both tasks",
		run: async (w) => {
			const a = await w.seed();
			const b = await w.seed();
			const rel = await addRelation(w.ctx, w.actor, a.id, {
				type: "blocks",
				taskId: b.id,
			});
			Object.assign(w, { a, b });
			w.ctx.published.splice(0);
			await removeRelation(w.ctx, w.actor, rel.id);
		},
		expected: (w) => {
			const x = w as unknown as { a: { id: string }; b: { id: string } };
			return [task("updated", x.a.id, 1), task("updated", x.b.id, 2)];
		},
	},
	{
		name: "createComment",
		run: async (w) => {
			const t = await w.seed();
			Object.assign(w, { t });
			await createComment(w.ctx, w.actor, t.id, { body: `${SECRET} comment` });
		},
		expected: (w) => [
			{
				type: "comments",
				taskId: (w as unknown as { t: { id: string } }).t.id,
				ref: "PUL-1",
			},
		],
	},
	{
		name: "updateComment",
		run: async (w) => {
			const t = await w.seed();
			const c = await createComment(w.ctx, w.actor, t.id, { body: "first" });
			Object.assign(w, { t });
			w.ctx.published.splice(0);
			await updateComment(w.ctx, w.actor, c.id, {
				body: `${SECRET} edited`,
			});
		},
		expected: (w) => [
			{
				type: "comments",
				taskId: (w as unknown as { t: { id: string } }).t.id,
				ref: "PUL-1",
			},
		],
	},
	{
		name: "deleteComment",
		run: async (w) => {
			const t = await w.seed();
			const c = await createComment(w.ctx, w.actor, t.id, { body: "first" });
			Object.assign(w, { t });
			w.ctx.published.splice(0);
			await deleteComment(w.ctx, w.actor, c.id);
		},
		expected: (w) => [
			{
				type: "comments",
				taskId: (w as unknown as { t: { id: string } }).t.id,
				ref: "PUL-1",
			},
		],
	},
	{
		name: "setReaction",
		run: async (w) => {
			const t = await w.seed();
			const c = await createComment(w.ctx, w.actor, t.id, { body: "first" });
			Object.assign(w, { t });
			w.ctx.published.splice(0);
			await setReaction(w.ctx, w.actor, c.id, "+1", true);
		},
		expected: (w) => [
			{
				type: "comments",
				taskId: (w as unknown as { t: { id: string } }).t.id,
				ref: "PUL-1",
			},
		],
	},
	{
		name: "addAttachment",
		run: async (w) => {
			const t = await w.seed();
			Object.assign(w, { t });
			await addAttachment(
				w.ctx,
				w.actor,
				t.id,
				{ name: `${SECRET}.txt`, contentType: "text/plain" },
				new Uint8Array([1, 2, 3]),
			);
		},
		expected: (w) => [
			task("updated", (w as unknown as { t: { id: string } }).t.id, 1),
		],
	},
	{
		name: "deleteAttachment",
		run: async (w) => {
			const t = await w.seed();
			const a = await addAttachment(
				w.ctx,
				w.actor,
				t.id,
				{ name: `${SECRET}.txt`, contentType: "text/plain" },
				new Uint8Array([1, 2, 3]),
			);
			Object.assign(w, { t });
			w.ctx.published.splice(0);
			await deleteAttachment(w.ctx, w.actor, a.id);
		},
		expected: (w) => [
			task("updated", (w as unknown as { t: { id: string } }).t.id, 1),
		],
	},
];

describe("every writing service announces what changed", () => {
	for (const c of CASES) {
		it(c.name, async () => {
			const w = await world();
			await c.run(w);
			expect(events(w)).toEqual(
				c.expected(w).map((e) =>
					expect.objectContaining({
						workspaceId: w.ws.id,
						projectId: w.project.id,
						actorId: w.ana.id,
						...e,
					}),
				),
			);
			noLeak(w);
		});
	}

	it("a no-op update and a no-op move announce nothing", async () => {
		const w = await world();
		const t = await w.seed();
		await updateTask(w.ctx, w.actor, t.id, { title: t.title });
		await moveTask(w.ctx, w.actor, t.id, { statusId: w.todo });
		expect(events(w)).toEqual([]);
	});

	it("a failed update announces nothing", async () => {
		const w = await world();
		const t = await w.seed();
		await expect(
			updateTask(w.ctx, w.actor, t.id, { statusId: "nope" }),
		).rejects.toThrow();
		expect(events(w)).toEqual([]);
	});
});
