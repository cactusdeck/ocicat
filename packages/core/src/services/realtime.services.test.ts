import type { LiveEvent, ViewConfig } from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { apiTokens, projects, taskLabels, tasks, users } from "../db/schema";
import {
	invitationLink,
	makeApiToken,
	seedLabel,
	seedMembership,
	seedTask,
	seedTeam,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { claimWorkspaceAdmin, setInstanceAdmin } from "./admin";
import { addAttachment, deleteAttachment } from "./attachments";
import {
	createComment,
	deleteComment,
	setReaction,
	updateComment,
} from "./comments";
import { acceptInvitation, createInvitation } from "./invitations";
import { createLabel, deleteLabel, updateLabel } from "./labels";
import {
	leaveWorkspace,
	removeMember,
	setUserDisabled,
	updateMember,
} from "./members";
import { loginWithProvider } from "./oauthLogin";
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
import {
	addTeamMember,
	createTeam,
	deleteTeam,
	removeTeamMember,
	updateTeam,
} from "./teams";
import { updateProfile } from "./users";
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
			// Bob read the new project and no longer does.
			members(w, w.bob.id),
			at("archived"),
			at("unarchived"),
		]);
		noLeak(w);
	});

	it("setProjectAccess tells, one by one, whoever stops reading the project (and nobody else)", async () => {
		const w = await world();
		await setProjectAccess(w.ctx, w.actor, w.project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [w.ana.id, w.bob.id],
		});
		w.ctx.published.splice(0);
		await setProjectAccess(w.ctx, w.actor, w.project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [w.ana.id],
		});
		expect(w.ctx.published).toEqual([
			{
				event: expect.objectContaining({
					type: "project",
					op: "access",
					projectId: w.project.id,
				}),
			},
			members(w, w.bob.id),
		]);
		// Gaining or keeping access tells no one in particular.
		w.ctx.published.splice(0);
		await setProjectAccess(w.ctx, w.actor, w.project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [w.ana.id, w.bob.id],
		});
		expect(w.ctx.published).toHaveLength(1);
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

const members = (w: World, to?: string, workspaceId = w.ws.id) => ({
	event: expect.objectContaining({
		type: "members",
		workspaceId,
		projectId: null,
	}),
	...(to === undefined ? {} : { to }),
});
const publicMembers = (w: World) => members(w);

describe("people, teams, invitations and admin announce access changes", () => {
	it("updateMember, removeMember and leaveWorkspace tell the workspace and the person", async () => {
		const w = await world();
		await updateMember(w.ctx, w.actor, w.ws.id, w.bob.id, { role: "guest" });
		await removeMember(w.ctx, w.actor, w.ws.id, w.bob.id);
		await seedMembership(w.ctx, { workspaceId: w.ws.id, userId: w.bob.id });
		await leaveWorkspace(w.ctx, as(w.bob.id), w.ws.id);
		expect(w.ctx.published).toEqual([
			publicMembers(w),
			members(w, w.bob.id),
			publicMembers(w),
			members(w, w.bob.id),
			publicMembers(w),
			members(w, w.bob.id),
		]);
		expect(w.ctx.published[4]?.event).toEqual(
			expect.objectContaining({ actorId: w.bob.id }),
		);
		noLeak(w);
	});

	it("updateMember to the same role and claimWorkspaceAdmin by an admin announce nothing", async () => {
		const w = await world();
		await updateMember(w.ctx, w.actor, w.ws.id, w.bob.id, { role: "member" });
		await claimWorkspaceAdmin(w.ctx, w.actor, w.ws.id);
		expect(w.ctx.published).toEqual([]);
	});

	it("disabling an installation admin who is not a member still tells every workspace", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		const root = await seedUser(w.ctx, { isInstanceAdmin: true });
		await setUserDisabled(w.ctx, w.actor, root.id, true);
		const wsIds = w.ctx.published.map(
			(i) => (i.event as { workspaceId: string }).workspaceId,
		);
		expect(new Set(wsIds)).toEqual(new Set([w.ws.id, other.id]));
		expect(w.ctx.published.every((i) => i.to === root.id)).toBe(true);
	});

	it("setUserDisabled announces one targeted members event per workspace of the person, only when it changes", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		await seedMembership(w.ctx, { workspaceId: other.id, userId: w.bob.id });
		await setUserDisabled(w.ctx, w.actor, w.bob.id, true);
		const wsIds = w.ctx.published.map(
			(i) => (i.event as { workspaceId: string }).workspaceId,
		);
		expect(new Set(wsIds)).toEqual(new Set([w.ws.id, other.id]));
		expect(w.ctx.published.every((i) => i.to === w.bob.id)).toBe(true);
		expect(w.ctx.published).toHaveLength(2);
		w.ctx.published.splice(0);
		await setUserDisabled(w.ctx, w.actor, w.bob.id, false);
		expect(w.ctx.published).toHaveLength(2);
	});

	it("disabling a person tells the agents whose tokens they created, in those tokens' workspace", async () => {
		const w = await world();
		const agent = await seedUser(w.ctx, { kind: "agent", email: null });
		await seedMembership(w.ctx, { workspaceId: w.ws.id, userId: agent.id });
		await makeApiToken(w.ctx, {
			userId: agent.id,
			workspaceId: w.ws.id,
			createdBy: w.bob.id,
		});
		await setUserDisabled(w.ctx, w.actor, w.bob.id, true);
		const toAgent = w.ctx.published.filter((i) => i.to === agent.id);
		expect(
			toAgent.map((i) => (i.event as { workspaceId: string }).workspaceId),
		).toEqual([w.ws.id]);
	});

	it("an expired token the person created is left alone: no revocation, no event, no notice", async () => {
		const w = await world();
		const agent = await seedUser(w.ctx, { kind: "agent", email: null });
		await seedMembership(w.ctx, { workspaceId: w.ws.id, userId: agent.id });
		const expired = await makeApiToken(w.ctx, {
			userId: agent.id,
			workspaceId: w.ws.id,
			createdBy: w.bob.id,
			expiresAt: w.ctx.now() - 1,
		});
		const events: string[] = [];
		w.ctx.hooks.adminEvents = [async (a) => void events.push(a.event.kind)];
		await setUserDisabled(w.ctx, w.actor, w.bob.id, true);
		expect(events).not.toContain("token.revoked");
		expect(w.ctx.published.filter((i) => i.to === agent.id)).toEqual([]);
		const [row] = await w.ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, expired.id));
		expect(row?.revokedAt).toBeNull();
	});

	it("setInstanceAdmin tells the person in every workspace, only when it changes", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		await setInstanceAdmin(w.ctx, w.actor, w.bob.id, { isInstanceAdmin: true });
		expect(w.ctx.published).toHaveLength(2);
		expect(w.ctx.published.every((i) => i.to === w.bob.id)).toBe(true);
		expect(
			new Set(
				w.ctx.published.map(
					(i) => (i.event as { workspaceId: string }).workspaceId,
				),
			),
		).toEqual(new Set([w.ws.id, other.id]));
		w.ctx.published.splice(0);
		await setInstanceAdmin(w.ctx, w.actor, w.bob.id, { isInstanceAdmin: true });
		expect(w.ctx.published).toEqual([]);
	});

	it("claimWorkspaceAdmin tells the workspace and the claimant", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		await claimWorkspaceAdmin(w.ctx, w.actor, other.id);
		expect(w.ctx.published).toEqual([
			members(w, undefined, other.id),
			members(w, w.ana.id, other.id),
		]);
	});

	it("updateProfile announces members for each workspace only when name or avatar changes", async () => {
		const w = await world();
		const other = await seedWorkspace(w.ctx);
		await seedMembership(w.ctx, { workspaceId: other.id, userId: w.bob.id });
		await updateProfile(w.ctx, as(w.bob.id), { theme: "dark" });
		expect(w.ctx.published).toEqual([]);
		await updateProfile(w.ctx, as(w.bob.id), { name: `${SECRET} Robert` });
		expect(w.ctx.published).toHaveLength(2);
		expect(w.ctx.published.every((i) => i.to === undefined)).toBe(true);
		expect(
			w.ctx.published.every(
				(i) => (i.event as { actorId: string }).actorId === w.bob.id,
			),
		).toBe(true);
		noLeak(w);
	});

	it("team changes announce members; membership changes also tell the person and the projects of the team", async () => {
		const w = await world();
		const t = await createTeam(w.ctx, w.actor, w.ws.id, {
			name: `${SECRET} team`,
		});
		await updateTeam(w.ctx, w.actor, t.id, { name: `${SECRET} team 2` });
		await setProjectAccess(w.ctx, w.actor, w.project.id, {
			visibility: "restricted",
			teamIds: [t.id],
			memberIds: [w.ana.id],
		});
		w.ctx.published.splice(0);
		await addTeamMember(w.ctx, w.actor, t.id, w.bob.id);
		await removeTeamMember(w.ctx, w.actor, t.id, w.bob.id);
		const access = {
			event: expect.objectContaining({
				type: "project",
				op: "access",
				projectId: w.project.id,
			}),
		};
		expect(w.ctx.published).toEqual([
			publicMembers(w),
			members(w, w.bob.id),
			access,
			publicMembers(w),
			members(w, w.bob.id),
			access,
		]);
		w.ctx.published.splice(0);
		await deleteTeam(w.ctx, w.actor, t.id);
		expect(w.ctx.published).toEqual([publicMembers(w), access]);
		noLeak(w);
	});

	it("createTeam and updateTeam announce members", async () => {
		const w = await world();
		const t = await createTeam(w.ctx, w.actor, w.ws.id, {
			name: `${SECRET} team`,
		});
		await updateTeam(w.ctx, w.actor, t.id, { name: `${SECRET} team 2` });
		expect(w.ctx.published).toEqual([publicMembers(w), publicMembers(w)]);
	});

	it("accepting an invitation (new account) announces the new member, the person and the team's projects", async () => {
		const w = await world();
		const team = await seedTeam(w.ctx, { workspaceId: w.ws.id });
		await setProjectAccess(w.ctx, w.actor, w.project.id, {
			visibility: "restricted",
			teamIds: [team.id],
			memberIds: [w.ana.id],
		});
		w.ctx.published.splice(0);
		const inv = await createInvitation(w.ctx, w.actor, w.ws.id, {
			email: "new@ocicat.test",
			role: "member",
			teamIds: [team.id],
		});
		expect(w.ctx.published).toEqual([]);
		const token = invitationLink(w.ctx, inv).split("/invite/")[1] ?? "";
		w.ctx.published.splice(0);
		const res = await acceptInvitation(w.ctx, null, token, {
			name: `${SECRET} Newcomer`,
			password: "a long enough password",
		});
		expect(w.ctx.published).toEqual([
			publicMembers(w),
			members(w, res.user.id),
			{
				event: expect.objectContaining({
					type: "project",
					op: "access",
					projectId: w.project.id,
				}),
			},
		]);
		expect(w.ctx.published[0]?.event).toEqual(
			expect.objectContaining({ actorId: res.user.id }),
		);
		noLeak(w);
	});

	it("accepting an invitation with a session, and a provider sign-up, announce the new member; a plain provider login does not", async () => {
		const w = await world();
		const mk = async (email: string) =>
			invitationLink(
				w.ctx,
				await createInvitation(w.ctx, w.actor, w.ws.id, {
					email,
					role: "member",
					teamIds: [],
				}),
			).split("/invite/")[1] ?? "";
		const carlos = await seedMemberless(w, "carlos@ocicat.test");
		w.ctx.published.splice(0);
		await acceptInvitation(
			w.ctx,
			as(carlos.id),
			await mk("carlos@ocicat.test"),
			{},
		);
		expect(w.ctx.published).toEqual([publicMembers(w), members(w, carlos.id)]);
		w.ctx.published.splice(0);
		const token = await mk("luz@ocicat.test");
		w.ctx.published.splice(0);
		const login = await loginWithProvider(w.ctx, {
			provider: "google",
			providerUserId: "g-9",
			email: "luz@ocicat.test",
			emailVerified: true,
			name: `${SECRET} Luz`,
			inviteToken: token,
		} as Parameters<typeof loginWithProvider>[1]);
		expect(login.invitation).toBe("accepted");
		expect(w.ctx.published).toEqual([
			publicMembers(w),
			members(w, login.user.id),
		]);
		w.ctx.published.splice(0);
		await loginWithProvider(w.ctx, {
			provider: "google",
			providerUserId: "g-9",
			email: "luz@ocicat.test",
			emailVerified: true,
			name: "Luz",
		} as Parameters<typeof loginWithProvider>[1]);
		expect(w.ctx.published).toEqual([]);
	});
});

const seedMemberless = (w: World, email: string) =>
	seedUser(w.ctx, { email, name: `${SECRET} Carlos` });

describe("delivery guarantees seen through a real service", () => {
	it("createTask is already readable when its event is published, and a throwing bus never breaks it", async () => {
		const seen: number[] = [];
		const w = await world();
		const bus = {
			publish: () => {
				seen.push(1);
				// Runs after the commit: the new task is visible to a plain read.
				void w.ctx.db
					.select()
					.from(tasks)
					.then((rows) => seen.push(rows.length));
				throw new Error("hub down");
			},
		};
		const ctx = { ...w.ctx, bus };
		const out = await createTask(ctx, w.actor, {
			projectId: w.project.id,
			title: `${SECRET} title`,
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(out.ref).toBe("PUL-1");
		expect(seen).toEqual([1, 1]);
		expect(w.ctx.warnings).toHaveLength(1);
		expect(w.ctx.warnings[0]).toContain("hub down");
	});

	it("a service that fails after announcing publishes nothing", async () => {
		const w = await world();
		const t = await w.seed();
		await expect(
			updateTask(w.ctx, w.actor, t.id, {
				title: `${SECRET} new`,
				statusId: "nope",
			}),
		).rejects.toThrow();
		await expect(
			createComment(w.ctx, as("ghost"), t.id, { body: `${SECRET} hi` }),
		).rejects.toThrow();
		expect(w.ctx.published).toEqual([]);
	});

	it("no event of a whole session carries any content", async () => {
		const w = await world();
		const t = await createTask(w.ctx, w.actor, {
			projectId: w.project.id,
			title: `${SECRET} title`,
			description: `${SECRET} description`,
		});
		await updateTask(w.ctx, w.actor, t.id, { description: `${SECRET} again` });
		await createComment(w.ctx, w.actor, t.id, { body: `${SECRET} comment` });
		await createLabel(w.ctx, w.actor, w.ws.id, {
			name: `${SECRET} label`,
			color: "red",
		});
		expect(w.ctx.published.length).toBeGreaterThan(3);
		const text = JSON.stringify(w.ctx.published);
		for (const word of [SECRET, "title", "description"])
			expect(text).not.toContain(word);
		// Only ids, reference, type, author and instant.
		for (const { event } of w.ctx.published)
			expect(Object.keys(event).sort()).not.toContain("title");
	});
});
