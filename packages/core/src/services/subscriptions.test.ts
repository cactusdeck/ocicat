import type { TemplateBody } from "@cactusdeck/pulso-shared";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	notifications,
	projectMembers,
	subscriptions,
	taskAssignees,
} from "../db/schema";
import {
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createComment, updateComment } from "./comments";
import { purgeDeletedTasks } from "./maintenance";
import { getProject } from "./projects";
import { setSubscription } from "./subscriptions";
import { getTaskById } from "./taskReads";
import {
	createTask,
	createTasks,
	deleteTask,
	moveTask,
	updateTask,
} from "./tasks";
import { createTemplate } from "./templates";

/** Ana (admin), Bob and Cat (members), Dan (member), project PUL; Ana's task. */
async function setup() {
	const s = await setupTasks();
	const cat = await seedUser(s.ctx, { name: "Cat" });
	const dan = await seedUser(s.ctx, { name: "Dan" });
	for (const u of [cat, dan])
		await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: u.id });
	const task = await createTask(s.ctx, as(s.ana.id), {
		projectId: s.project.id,
		title: "Quokka",
	});
	return { ...s, cat, dan, task };
}
type S = Awaited<ReturnType<typeof setup>>;

const kindsOf = async (s: S, userId: string) =>
	(
		await s.ctx.db
			.select({ kind: notifications.kind })
			.from(notifications)
			.where(eq(notifications.userId, userId))
			.orderBy(asc(notifications.id))
	).map((r) => r.kind);

const taskRow = async (s: S, userId: string, taskId = s.task.id) => {
	const [row] = await s.ctx.db
		.select({ state: subscriptions.state })
		.from(subscriptions)
		.where(
			and(
				eq(subscriptions.userId, userId),
				eq(subscriptions.targetType, "task"),
				eq(subscriptions.targetId, taskId),
			),
		);
	return row?.state ?? null;
};

const followTask = (s: S, userId: string, follow: boolean, id = s.task.id) =>
	setSubscription(s.ctx, as(userId), { type: "task", id }, follow);
const followProject = (s: S, userId: string, follow = true) =>
	setSubscription(
		s.ctx,
		as(userId),
		{ type: "project", id: s.project.id },
		follow,
	);
const mention = (id: string) => `hello <@${id}>`;
const toDone = (s: S, actor: string, id = s.task.id) =>
	moveTask(s.ctx, as(actor), id, { statusId: s.status("Hecho").id });

describe("following automatically", () => {
	it("creating, being assigned, commenting or being mentioned leaves a `following` row", async () => {
		const s = await setup();
		expect(await taskRow(s, s.ana.id)).toBe("following");
		await updateTask(s.ctx, as(s.ana.id), s.task.id, {
			addAssigneeIds: [s.bob.id],
		});
		expect(await taskRow(s, s.bob.id)).toBe("following");
		await createComment(s.ctx, as(s.cat.id), s.task.id, { body: "me" });
		expect(await taskRow(s, s.cat.id)).toBe("following");
		await createComment(s.ctx, as(s.ana.id), s.task.id, {
			body: mention(s.dan.id),
		});
		expect(await taskRow(s, s.dan.id)).toBe("following");
	});

	it("assignees at creation follow, and a mention added by an edit follows too", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "With people",
			assigneeIds: [s.bob.id],
		});
		expect(await taskRow(s, s.bob.id, t.id)).toBe("following");
		const c = await createComment(s.ctx, as(s.ana.id), t.id, { body: "x" });
		await updateComment(s.ctx, as(s.ana.id), c.id, { body: mention(s.cat.id) });
		expect(await taskRow(s, s.cat.id, t.id)).toBe("following");
	});

	it("a commenter who follows hears the next comments", async () => {
		const s = await setup();
		await createComment(s.ctx, as(s.cat.id), s.task.id, { body: "me" });
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "and me" });
		expect(await kindsOf(s, s.cat.id)).toEqual(["comment"]);
	});
});

describe("unfollowing a task", () => {
	it("stores `muted`; commenting again does not follow again and comments stop", async () => {
		const s = await setup();
		await createComment(s.ctx, as(s.cat.id), s.task.id, { body: "me" });
		expect(await followTask(s, s.cat.id, false)).toEqual({ state: "muted" });
		expect(await taskRow(s, s.cat.id)).toBe("muted");
		await createComment(s.ctx, as(s.cat.id), s.task.id, { body: "another" });
		expect(await taskRow(s, s.cat.id)).toBe("muted");
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "hello" });
		await toDone(s, s.bob.id);
		expect(await kindsOf(s, s.cat.id)).toEqual([]);
	});

	it("the creator who mutes hears no comment and no status", async () => {
		const s = await setup();
		await followTask(s, s.ana.id, false);
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "hello" });
		await toDone(s, s.bob.id);
		expect(await kindsOf(s, s.ana.id)).toEqual([]);
	});

	it("being assigned or mentioned after muting still notifies, and the mute stays", async () => {
		const s = await setup();
		await followTask(s, s.cat.id, false);
		await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			addAssigneeIds: [s.cat.id],
		});
		await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(s.cat.id),
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["assigned", "mention"]);
		expect(await taskRow(s, s.cat.id)).toBe("muted");
		// An assignee who muted the task hears no plain comment.
		await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: "nothing else",
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["assigned", "mention"]);
	});

	it("following again replaces the mute", async () => {
		const s = await setup();
		await followTask(s, s.cat.id, false);
		expect(await followTask(s, s.cat.id, true)).toEqual({
			state: "following",
		});
		expect(await taskRow(s, s.cat.id)).toBe("following");
	});
});

describe("following a task by hand", () => {
	it("a follower hears `comment` and `status`", async () => {
		const s = await setup();
		await followTask(s, s.cat.id, true);
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "hello" });
		await toDone(s, s.bob.id);
		expect(await kindsOf(s, s.cat.id)).toEqual(["comment", "status"]);
	});
});

describe("following a project", () => {
	it("a follower hears `created` and `status` of every task, never of their own", async () => {
		const s = await setup();
		expect(await followProject(s, s.cat.id)).toEqual({ state: "following" });
		const t = await createTask(s.ctx, as(s.bob.id), {
			projectId: s.project.id,
			title: "Nueva",
		});
		await toDone(s, s.bob.id, t.id);
		expect(await kindsOf(s, s.cat.id)).toEqual(["created", "status"]);
		await createTask(s.ctx, as(s.cat.id), {
			projectId: s.project.id,
			title: "Mine",
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["created", "status"]);
	});

	it("comments of the project's tasks are not for project followers", async () => {
		const s = await setup();
		await followProject(s, s.cat.id);
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "hello" });
		expect(await kindsOf(s, s.cat.id)).toEqual([]);
	});

	it("assigned at creation in a followed project: one `assigned`, no `created`", async () => {
		const s = await setup();
		await followProject(s, s.cat.id);
		await createTask(s.ctx, as(s.bob.id), {
			projectId: s.project.id,
			title: "For Cat",
			assigneeIds: [s.cat.id],
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["assigned"]);
	});

	it("a task muted wins over the followed project", async () => {
		const s = await setup();
		await followProject(s, s.cat.id);
		await followTask(s, s.cat.id, false);
		await toDone(s, s.bob.id);
		expect(await kindsOf(s, s.cat.id)).toEqual([]);
	});

	it("unfollowing a project removes the row: state none", async () => {
		const s = await setup();
		await followProject(s, s.cat.id);
		expect(await followProject(s, s.cat.id, false)).toEqual({ state: "none" });
		const rows = await s.ctx.db
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.userId, s.cat.id));
		expect(rows).toEqual([]);
		await createTask(s.ctx, as(s.bob.id), {
			projectId: s.project.id,
			title: "Nueva",
		});
		expect(await kindsOf(s, s.cat.id)).toEqual([]);
	});

	it("bulk creation and a template with sub-tasks: one `created` per task created", async () => {
		const s = await setup();
		await followProject(s, s.cat.id);
		await createTasks(s.ctx, as(s.bob.id), [
			{ projectId: s.project.id, title: "One" },
			{ projectId: s.project.id, title: "Two" },
		]);
		expect(await kindsOf(s, s.cat.id)).toEqual(["created", "created"]);
		const body: TemplateBody = {
			type: "task",
			title: "",
			description: "",
			priority: "none",
			labelIds: [],
			assigneeIds: [],
			estimate: null,
			fields: {},
			subtasks: ["a", "b"],
		};
		const tpl = await createTemplate(s.ctx, as(s.bob.id), s.project.id, {
			name: "With children",
			body,
		});
		await createTask(s.ctx, as(s.bob.id), {
			projectId: s.project.id,
			title: "Mother",
			templateId: tpl.id,
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(Array(5).fill("created"));
	});

	it("someone who lost access since keeps the row and hears nothing", async () => {
		const s = await setup();
		const { project: secret, statuses } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		for (const u of [s.bob.id, s.cat.id])
			await s.ctx.db
				.insert(projectMembers)
				.values({ projectId: secret.id, userId: u, createdAt: 0 });
		await setSubscription(
			s.ctx,
			as(s.cat.id),
			{ type: "project", id: secret.id },
			true,
		);
		await s.ctx.db
			.delete(projectMembers)
			.where(eq(projectMembers.userId, s.cat.id));
		await createTask(s.ctx, as(s.bob.id), {
			projectId: secret.id,
			title: "Hidden",
			statusId: statuses[0]?.id,
		});
		expect(await kindsOf(s, s.cat.id)).toEqual([]);
		expect(
			await s.ctx.db
				.select()
				.from(subscriptions)
				.where(eq(subscriptions.userId, s.cat.id)),
		).toHaveLength(1);
	});
});

describe("who may follow", () => {
	async function secretWorld() {
		const s = await setup();
		const { project: secret, statuses } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const t = await seedTask(s.ctx, {
			projectId: secret.id,
			statusId: statuses[0]?.id ?? "",
		});
		return { s, secret, t };
	}

	it("a task or project the person cannot read is `not_found`, the same as one that does not exist", async () => {
		const { s, secret, t } = await secretWorld();
		const hidden = await rejection(followTask(s, s.cat.id, true, t.id));
		const ghost = await rejection(
			followTask(s, s.cat.id, true, "does-not-exist"),
		);
		expect(hidden).toMatchObject({ code: "not_found" });
		expect(hidden?.message).toBe(ghost?.message);
		const hiddenP = await rejection(
			setSubscription(
				s.ctx,
				as(s.cat.id),
				{ type: "project", id: secret.id },
				true,
			),
		);
		const ghostP = await rejection(
			setSubscription(
				s.ctx,
				as(s.cat.id),
				{ type: "project", id: "does-not-exist" },
				true,
			),
		);
		expect(hiddenP).toMatchObject({ code: "not_found" });
		expect(hiddenP?.message).toBe(ghostP?.message);
		expect(await s.ctx.db.select().from(subscriptions)).toHaveLength(
			// Ana follows her own task (created in setup); nothing else was written.
			1,
		);
	});

	it("a token never follows or unfollows (forbidden), not even a read token", async () => {
		const s = await setup();
		for (const scope of ["read", "write"] as const) {
			const token: Actor = {
				kind: "user",
				userId: s.bob.id,
				via: "api",
				token: {
					id: "t1",
					workspaceId: s.ws.id,
					scope,
					projectIds: null,
					clientName: null,
				},
			};
			for (const target of [
				{ type: "task", id: s.task.id },
				{ type: "project", id: s.project.id },
			] as const)
				expect(
					await rejection(setSubscription(s.ctx, token, target, true)),
				).toMatchObject({ code: "forbidden" });
		}
		expect(await taskRow(s, s.bob.id)).toBeNull();
	});

	it("an invalid target is a validation error", async () => {
		const s = await setup();
		expect(
			await rejection(
				setSubscription(
					s.ctx,
					as(s.bob.id),
					{ type: "label" as "task", id: s.task.id },
					true,
				),
			),
		).toMatchObject({ code: "validation" });
	});

	it("following tells only that person's tabs, with ids only", async () => {
		const s = await setup();
		s.ctx.published.length = 0;
		await followTask(s, s.bob.id, true);
		await followProject(s, s.bob.id);
		expect(s.ctx.published).toEqual([
			{
				event: {
					type: "subscription",
					workspaceId: s.ws.id,
					projectId: s.project.id,
					taskId: s.task.id,
					at: s.ctx.now(),
				},
				to: s.bob.id,
			},
			{
				event: {
					type: "subscription",
					workspaceId: s.ws.id,
					projectId: s.project.id,
					taskId: null,
					at: s.ctx.now(),
				},
				to: s.bob.id,
			},
		]);
	});
});

describe("deleting", () => {
	it("a task in the trash keeps its rows; purging it removes them", async () => {
		const s = await setup();
		await followTask(s, s.bob.id, true);
		await deleteTask(s.ctx, as(s.ana.id), s.task.id);
		expect(await taskRow(s, s.bob.id)).toBe("following");
		s.ctx.advance(1000);
		await purgeDeletedTasks(s.ctx, 0);
		expect(
			await s.ctx.db
				.select()
				.from(subscriptions)
				.where(eq(subscriptions.targetId, s.task.id)),
		).toEqual([]);
	});

	it("purging tasks leaves project rows alone", async () => {
		const s = await setup();
		await followProject(s, s.bob.id);
		await deleteTask(s.ctx, as(s.ana.id), s.task.id);
		s.ctx.advance(1000);
		await purgeDeletedTasks(s.ctx, 0);
		expect(
			await s.ctx.db
				.select()
				.from(subscriptions)
				.where(eq(subscriptions.userId, s.bob.id)),
		).toHaveLength(1);
	});
});

describe("`following` in the details", () => {
	it("task: creator and assignees follow until they mute; a hand follow or unfollow shows", async () => {
		const s = await setup();
		const detail = (userId: string) =>
			getTaskById(s.ctx, as(userId), s.task.id).then((d) => d.following);
		expect(await detail(s.ana.id)).toBe(true);
		expect(await detail(s.bob.id)).toBe(false);
		// An assignee written directly (no automatic row) still counts.
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: s.task.id, userId: s.cat.id, createdAt: 0 });
		expect(await detail(s.cat.id)).toBe(true);
		await followTask(s, s.cat.id, false);
		expect(await detail(s.cat.id)).toBe(false);
		await followTask(s, s.bob.id, true);
		expect(await detail(s.bob.id)).toBe(true);
	});

	it("task: the answers of create and update carry it for the author", async () => {
		const s = await setup();
		expect(s.task.following).toBe(true);
		const updated = await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			title: "Other",
		});
		expect(updated.following).toBe(false);
	});

	it("project: only a row counts", async () => {
		const s = await setup();
		const detail = (userId: string) =>
			getProject(s.ctx, as(userId), s.ws.id, s.project.id).then(
				(d) => d.following,
			);
		expect(await detail(s.cat.id)).toBe(false);
		await followProject(s, s.cat.id);
		expect(await detail(s.cat.id)).toBe(true);
		expect(await detail(s.bob.id)).toBe(false);
		await followProject(s, s.cat.id, false);
		expect(await detail(s.cat.id)).toBe(false);
	});
});
