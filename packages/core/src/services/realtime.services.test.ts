import type { LiveEvent, ViewConfig } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { projects, taskLabels, type tasks, users } from "../db/schema";
import { seedLabel, seedTask } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { addAttachment, deleteAttachment } from "./attachments";
import {
	createComment,
	deleteComment,
	setReaction,
	updateComment,
} from "./comments";
import { createLabel, deleteLabel, updateLabel } from "./labels";
import {
	createProject,
	setProjectAccess,
	setProjectArchived,
	updateProject,
} from "./projects";
import { addRelation, removeRelation } from "./relations";
import {
	createStatus,
	deleteStatus,
	moveStatus,
	updateStatus,
} from "./statuses";
import {
	createTask,
	deleteTask,
	moveTask,
	restoreTask,
	updateTask,
} from "./tasks";
import { createView, deleteView, updateView } from "./views";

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

const viewConfig: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "none",
};

const only = (w: World, expected: Record<string, unknown>[]) =>
	expect(w.ctx.published).toEqual(
		expected.map((e) =>
			typeof e.event === "object"
				? e
				: {
						event: expect.objectContaining({
							workspaceId: w.ws.id,
							actorId: w.ana.id,
							...e,
						}),
					},
		),
	);

describe("statuses, labels, projects and views announce what changed", () => {
	it("createStatus, updateStatus and moveStatus announce project statuses", async () => {
		const w = await world();
		const st = await createStatus(w.ctx, w.actor, w.project.id, {
			name: `${SECRET} status`,
			category: "started",
			color: "blue",
		});
		await updateStatus(w.ctx, w.actor, st.id, { name: `${SECRET} two` });
		await moveStatus(w.ctx, w.actor, st.id, { afterStatusId: null });
		const e = { type: "project", op: "statuses", projectId: w.project.id };
		only(w, [e, e, e]);
		noLeak(w);
	});

	it("deleteStatus announces the project and the few tasks it moved", async () => {
		const w = await world();
		const extra = await createStatus(w.ctx, w.actor, w.project.id, {
			name: `${SECRET} extra`,
			category: "started",
			color: "blue",
		});
		const a = await w.seed({ statusId: extra.id });
		const b = await w.seed({ statusId: extra.id });
		const gone = await w.seed({ statusId: extra.id, deletedAt: 5 });
		w.ctx.published.splice(0);
		await deleteStatus(w.ctx, w.actor, extra.id, {
			replacementStatusId: w.todo,
		});
		only(w, [
			{ type: "project", op: "statuses", projectId: w.project.id },
			{ type: "task", op: "moved", taskId: a.id, ref: "PUL-1" },
			{ type: "task", op: "moved", taskId: b.id, ref: "PUL-2" },
		]);
		expect(JSON.stringify(w.ctx.published)).not.toContain(gone.id);
	});

	it("deleteStatus over 20 tasks announces ONE project event, not 100 task events", async () => {
		const w = await world();
		const extra = await createStatus(w.ctx, w.actor, w.project.id, {
			name: `${SECRET} extra`,
			category: "started",
			color: "blue",
		});
		for (let i = 0; i < 100; i++) await w.seed({ statusId: extra.id });
		w.ctx.published.splice(0);
		await deleteStatus(w.ctx, w.actor, extra.id, {
			replacementStatusId: w.todo,
		});
		only(w, [{ type: "project", op: "statuses", projectId: w.project.id }]);
	});

	it("createLabel and updateLabel announce labels for the workspace", async () => {
		const w = await world();
		const l = await createLabel(w.ctx, w.actor, w.ws.id, {
			name: `${SECRET} label`,
			color: "red",
		});
		await updateLabel(w.ctx, w.actor, l.id, { color: "blue" });
		const e = { type: "labels", projectId: null };
		only(w, [e, e]);
		noLeak(w);
	});

	it("deleteLabel announces labels and the few tasks that had it", async () => {
		const w = await world();
		const l = await seedLabel(w.ctx, { workspaceId: w.ws.id });
		const a = await w.seed();
		const b = await w.seed();
		await w.ctx.db.insert(taskLabels).values([
			{ taskId: a.id, labelId: l.id },
			{ taskId: b.id, labelId: l.id },
		]);
		await deleteLabel(w.ctx, w.actor, l.id);
		only(w, [
			{ type: "labels", projectId: null },
			{ type: "task", op: "updated", taskId: a.id, ref: "PUL-1" },
			{ type: "task", op: "updated", taskId: b.id, ref: "PUL-2" },
		]);
	});

	it("deleteLabel over 20 tasks announces ONE labels event", async () => {
		const w = await world();
		const l = await seedLabel(w.ctx, { workspaceId: w.ws.id });
		for (let i = 0; i < 100; i++) {
			const t = await w.seed();
			await w.ctx.db.insert(taskLabels).values({ taskId: t.id, labelId: l.id });
		}
		await deleteLabel(w.ctx, w.actor, l.id);
		only(w, [{ type: "labels", projectId: null }]);
	});

	it("project create, update, archive, unarchive and access", async () => {
		const w = await world();
		const p = await createProject(w.ctx, w.actor, w.ws.id, {
			name: `${SECRET} Other`,
		});
		await updateProject(w.ctx, w.actor, p.id, { name: `${SECRET} Renamed` });
		await setProjectAccess(w.ctx, w.actor, p.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [w.ana.id],
		});
		await setProjectArchived(w.ctx, w.actor, p.id, true);
		await setProjectArchived(w.ctx, w.actor, p.id, true); // no change
		await setProjectArchived(w.ctx, w.actor, p.id, false);
		const at = (op: string) => ({ type: "project", op, projectId: p.id });
		only(w, [
			at("created"),
			at("updated"),
			at("access"),
			at("archived"),
			at("unarchived"),
		]);
		noLeak(w);
	});

	it("a shared view is announced to the workspace, a personal one only to its owner", async () => {
		const w = await world();
		const shared = await createView(w.ctx, w.actor, {
			workspaceId: w.ws.id,
			projectId: w.project.id,
			name: `${SECRET} shared`,
			shared: true,
			config: viewConfig,
		});
		const personal = await createView(w.ctx, w.actor, {
			workspaceId: w.ws.id,
			projectId: null,
			name: `${SECRET} mine`,
			shared: false,
			config: viewConfig,
		});
		await updateView(w.ctx, w.actor, personal.id, { name: `${SECRET} mine 2` });
		await deleteView(w.ctx, w.actor, shared.id);
		const items = w.ctx.published;
		expect(items.map((i) => [i.event.type, i.to])).toEqual([
			["views", undefined],
			["views", w.ana.id],
			["views", w.ana.id],
			["views", undefined],
		]);
		expect(
			items.map((i) => (i.event as { projectId?: string }).projectId),
		).toEqual([w.project.id, null, null, w.project.id]);
		noLeak(w);
	});

	it("sharing a personal view tells the owner and the workspace; unsharing too", async () => {
		const w = await world();
		const v = await createView(w.ctx, w.actor, {
			workspaceId: w.ws.id,
			projectId: null,
			name: `${SECRET} v`,
			shared: false,
			config: viewConfig,
		});
		w.ctx.published.splice(0);
		await updateView(w.ctx, w.actor, v.id, { shared: true });
		await updateView(w.ctx, w.actor, v.id, { shared: false });
		expect(w.ctx.published.map((i) => i.to)).toEqual([
			undefined,
			w.ana.id,
			undefined,
			w.ana.id,
		]);
	});
});
