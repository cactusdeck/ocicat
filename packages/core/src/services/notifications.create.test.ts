import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { notifications, projectMembers, taskAssignees } from "../db/schema";
import {
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { createComment, updateComment } from "./comments";
import { createTask, moveTask, updateTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const cat = await seedUser(s.ctx, { name: "Cat" });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cat.id });
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
		createdBy: s.ana.id,
	});
	return { ...s, cat, task };
}
type S = Awaited<ReturnType<typeof setup>>;

const rowsOf = (s: S, userId: string) =>
	s.ctx.db
		.select()
		.from(notifications)
		.where(eq(notifications.userId, userId))
		.orderBy(asc(notifications.id));
const kindsOf = async (s: S, userId: string) =>
	(await rowsOf(s, userId)).map((r) => r.kind);
const mention = (id: string) => `hola <@${id}>`;

describe("notification creation: mention", () => {
	it("a new comment mentioning someone notifies them, with comment and actor", async () => {
		const s = await setup();
		const c = await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(s.cat.id),
		});
		const [n] = await rowsOf(s, s.cat.id);
		expect(n).toMatchObject({
			kind: "mention",
			taskId: s.task.id,
			workspaceId: s.ws.id,
			commentId: c.id,
			actorId: s.bob.id,
			readAt: null,
		});
	});
	it("mentioning yourself creates nothing", async () => {
		const s = await setup();
		await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(s.bob.id),
		});
		expect(await rowsOf(s, s.bob.id)).toEqual([]);
	});
	it("an edit notifies only the newly added mentions", async () => {
		const s = await setup();
		const c = await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(s.cat.id),
		});
		await updateComment(s.ctx, as(s.bob.id), c.id, {
			body: `${mention(s.cat.id)} otra vez`,
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["mention"]);
		await updateComment(s.ctx, as(s.bob.id), c.id, {
			body: `${mention(s.cat.id)} y <@${s.ana.id}>`,
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["mention"]);
		// ana created the task, so the first comment also reached her as `comment`.
		expect(await kindsOf(s, s.ana.id)).toEqual(["comment", "mention"]);
	});
	it("a guest with access is notified; one who lost access since is not", async () => {
		const s = await setup();
		const guest = await seedUser(s.ctx, { name: "Gina" });
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: guest.id,
			role: "guest",
		});
		await s.ctx.db
			.insert(projectMembers)
			.values({ projectId: s.project.id, userId: guest.id, createdAt: 0 });
		const c = await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(guest.id),
		});
		expect(await kindsOf(s, guest.id)).toEqual(["mention"]);
		// Access removed; the comment keeps the old mention, so editing it to
		// add text must not notify (not new) and must not fail.
		await s.ctx.db
			.delete(projectMembers)
			.where(eq(projectMembers.userId, guest.id));
		await updateComment(s.ctx, as(s.bob.id), c.id, {
			body: `${mention(guest.id)} mas`,
		});
		expect(await kindsOf(s, guest.id)).toEqual(["mention"]);
	});
	it("a mention for someone who cannot read the project is rejected and notifies nobody", async () => {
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
		await s.ctx.db
			.insert(projectMembers)
			.values({ projectId: secret.id, userId: s.bob.id, createdAt: 0 });
		await expect(
			createComment(s.ctx, as(s.bob.id), t.id, { body: mention(s.cat.id) }),
		).rejects.toMatchObject({ code: "validation" });
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
	});
});

describe("notification creation: assigned", () => {
	it("createTask notifies each assignee but not the author", async () => {
		const s = await setup();
		await createTask(s.ctx, as(s.bob.id), {
			projectId: s.project.id,
			title: "A",
			assigneeIds: [s.bob.id, s.cat.id],
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["assigned"]);
		expect(await rowsOf(s, s.bob.id)).toEqual([]);
	});
	it("updateTask notifies only people added, not those already assigned", async () => {
		const s = await setup();
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: s.task.id, userId: s.bob.id, createdAt: 0 });
		await updateTask(s.ctx, as(s.ana.id), s.task.id, {
			addAssigneeIds: [s.bob.id, s.cat.id],
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["assigned"]);
		expect(await rowsOf(s, s.bob.id)).toEqual([]);
	});
	it("assigning yourself creates nothing", async () => {
		const s = await setup();
		await updateTask(s.ctx, as(s.cat.id), s.task.id, {
			addAssigneeIds: [s.cat.id],
		});
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
	});
	it("a person who cannot read the project gets nothing", async () => {
		const s = await setup();
		const { project: secret, statuses } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		await s.ctx.db
			.insert(projectMembers)
			.values({ projectId: secret.id, userId: s.bob.id, createdAt: 0 });
		const t = await seedTask(s.ctx, {
			projectId: secret.id,
			statusId: statuses[0]?.id ?? "",
		});
		// Direct write path: assignable check already rejects, so assign through
		// the table and trigger a status change instead.
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: t.id, userId: s.cat.id, createdAt: 0 });
		const done = statuses.find((x) => x.name === "Hecho");
		await moveTask(s.ctx, as(s.ana.id), t.id, { statusId: done?.id });
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
	});
});

describe("notification creation: comment", () => {
	it("notifies assignees and the creator, never the commenter", async () => {
		const s = await setup();
		await s.ctx.db.insert(taskAssignees).values([
			{ taskId: s.task.id, userId: s.bob.id, createdAt: 0 },
			{ taskId: s.task.id, userId: s.cat.id, createdAt: 0 },
		]);
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "ok" });
		expect(await kindsOf(s, s.cat.id)).toEqual(["comment"]);
		expect(await kindsOf(s, s.ana.id)).toEqual(["comment"]); // creator
		expect(await rowsOf(s, s.bob.id)).toEqual([]);
	});
	it("a person who does not follow the task gets nothing", async () => {
		const s = await setup();
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "ok" });
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
	});
	it("mention and assigned in the same comment gives one `mention`", async () => {
		const s = await setup();
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: s.task.id, userId: s.cat.id, createdAt: 0 });
		await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(s.cat.id),
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["mention"]);
	});
	it("editing a comment creates no `comment` notification", async () => {
		const s = await setup();
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: s.task.id, userId: s.cat.id, createdAt: 0 });
		const c = await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: "uno",
		});
		await updateComment(s.ctx, as(s.bob.id), c.id, { body: "dos" });
		expect(await kindsOf(s, s.cat.id)).toEqual(["comment"]);
	});
});

describe("notification creation: status", () => {
	it("moving to done notifies assignees and creator, not the mover", async () => {
		const s = await setup();
		await s.ctx.db.insert(taskAssignees).values([
			{ taskId: s.task.id, userId: s.bob.id, createdAt: 0 },
			{ taskId: s.task.id, userId: s.cat.id, createdAt: 0 },
		]);
		await moveTask(s.ctx, as(s.bob.id), s.task.id, {
			statusId: s.status("Hecho").id,
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["status"]);
		expect(await kindsOf(s, s.ana.id)).toEqual(["status"]);
		expect(await rowsOf(s, s.bob.id)).toEqual([]);
	});
	it("updateTask to canceled notifies; a started status does not", async () => {
		const s = await setup();
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: s.task.id, userId: s.cat.id, createdAt: 0 });
		await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			statusId: s.status("En curso").id,
		});
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
		await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			statusId: s.status("Cancelado").id,
		});
		expect(await kindsOf(s, s.cat.id)).toEqual(["status"]);
	});
	it("a rank-only move creates nothing", async () => {
		const s = await setup();
		await s.ctx.db
			.insert(taskAssignees)
			.values({ taskId: s.task.id, userId: s.cat.id, createdAt: 0 });
		await moveTask(s.ctx, as(s.bob.id), s.task.id, { atEnd: true });
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
	});
	it("the author as creator and assignee gets nothing", async () => {
		const s = await setup();
		await moveTask(s.ctx, as(s.ana.id), s.task.id, {
			statusId: s.status("Hecho").id,
		});
		expect(await rowsOf(s, s.ana.id)).toEqual([]);
	});
});

describe("notification creation: event and transaction", () => {
	it("announces a targeted notification event with the unread count", async () => {
		const s = await setup();
		await createComment(s.ctx, as(s.bob.id), s.task.id, {
			body: mention(s.cat.id),
		});
		const items = s.ctx.published.filter(
			(i) => i.event.type === "notification" && i.to === s.cat.id,
		);
		expect(items).toEqual([
			{
				to: s.cat.id,
				event: { type: "notification", workspaceId: s.ws.id, unread: 1 },
			},
		]);
	});
	it("a failed change leaves no notification and no event", async () => {
		const s = await setup();
		await expect(
			updateTask(s.ctx, as(s.bob.id), s.task.id, {
				addAssigneeIds: [s.cat.id],
				addLabelIds: ["no-such-label"],
			}),
		).rejects.toBeDefined();
		expect(await rowsOf(s, s.cat.id)).toEqual([]);
		expect(
			s.ctx.published.filter((i) => i.event.type === "notification"),
		).toEqual([]);
	});
	it("ids are ordered", async () => {
		const s = await setup();
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "a" });
		await createComment(s.ctx, as(s.bob.id), s.task.id, { body: "b" });
		const ids = (await rowsOf(s, s.ana.id)).map((r) => r.id);
		expect(ids).toEqual([...ids].sort());
		expect(ids[0]).toMatch(/^[0-9a-z]{10}-/);
	});
});
