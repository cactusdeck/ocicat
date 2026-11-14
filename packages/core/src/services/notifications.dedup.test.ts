import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { notifications } from "../db/schema";
import { seedMembership, seedTask, seedUser } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { updateTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const cat = await seedUser(s.ctx, { name: "Cat" });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cat.id });
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
	});
	return { ...s, cat, task };
}
const count = async (s: Awaited<ReturnType<typeof setup>>) =>
	(
		await s.ctx.db
			.select()
			.from(notifications)
			.where(eq(notifications.userId, s.cat.id))
	).length;
const toggle = async (s: Awaited<ReturnType<typeof setup>>, author: string) => {
	await updateTask(s.ctx, as(author), s.task.id, {
		addAssigneeIds: [s.cat.id],
	});
	await updateTask(s.ctx, as(author), s.task.id, {
		removeAssigneeIds: [s.cat.id],
	});
};

describe("assigned dedup", () => {
	it("assigning three times within 10 minutes by the same author gives one", async () => {
		const s = await setup();
		await toggle(s, s.bob.id);
		s.ctx.advance(60_000);
		await toggle(s, s.bob.id);
		s.ctx.advance(60_000);
		await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			addAssigneeIds: [s.cat.id],
		});
		expect(await count(s)).toBe(1);
	});
	it("after 10 minutes a new one is created", async () => {
		const s = await setup();
		await toggle(s, s.bob.id);
		s.ctx.advance(10 * 60_000 + 1);
		await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			addAssigneeIds: [s.cat.id],
		});
		expect(await count(s)).toBe(2);
	});
	it("once read, assigning again creates a new one", async () => {
		const s = await setup();
		await toggle(s, s.bob.id);
		await s.ctx.db
			.update(notifications)
			.set({ readAt: s.ctx.now() })
			.where(eq(notifications.userId, s.cat.id));
		await updateTask(s.ctx, as(s.bob.id), s.task.id, {
			addAssigneeIds: [s.cat.id],
		});
		expect(await count(s)).toBe(2);
	});
	it("a different author or a different task is not a duplicate", async () => {
		const s = await setup();
		await toggle(s, s.bob.id);
		await updateTask(s.ctx, as(s.ana.id), s.task.id, {
			addAssigneeIds: [s.cat.id],
		});
		expect(await count(s)).toBe(2);
		const other = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
		});
		await updateTask(s.ctx, as(s.bob.id), other.id, {
			addAssigneeIds: [s.cat.id],
		});
		expect(await count(s)).toBe(3);
	});
});

describe("kind on write", () => {
	it("rejects an unknown kind", async () => {
		const { createNotifications } = await import("./notifications");
		const s = await setup();
		const { runTx } = await import("../db/tx");
		const { projects } = await import("../db/schema");
		const [project] = await s.ctx.db.select().from(projects);
		await expect(
			runTx(s.ctx, (tx) =>
				createNotifications(s.ctx, tx, as(s.bob.id), s.task, project as never, [
					{ userId: s.cat.id, kind: "teleport" as never },
				]),
			),
		).rejects.toMatchObject({ code: "validation" });
	});
});
