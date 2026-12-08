import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { milestones, projectMembers, taskEvents } from "../db/schema";
import {
	seedMembership,
	seedMilestone,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listActivity } from "./activity";
import { getTaskById, listTasks } from "./taskReads";
import { createTask, createTasks, updateTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const actor = as(s.ana.id);
	const m1 = await seedMilestone(s.ctx, { workspaceId: s.ws.id, name: "Beta" });
	const m2 = await seedMilestone(s.ctx, { workspaceId: s.ws.id, name: "GA" });
	const guestUser = await seedUser(s.ctx, { name: "Gus" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guestUser.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guestUser.id, createdAt: 1 });
	const mk = (title = "T") =>
		createTask(s.ctx, actor, { projectId: s.project.id, title });
	return { ...s, actor, m1, m2, guest: as(guestUser.id), mk };
}

const history = async (s: Awaited<ReturnType<typeof setup>>, taskId: string) =>
	(
		await s.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, taskId))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
	)
		.filter((e) => e.kind === "milestone")
		.map((e) => JSON.parse(e.data) as unknown);

describe("a task in a milestone", () => {
	it("has no milestone by default and reads milestoneId in summary, detail and list", async () => {
		const s = await setup();
		const t = await s.mk();
		expect(t.milestoneId).toBeNull();
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: s.m1.id });
		expect((await getTaskById(s.ctx, s.actor, t.id)).milestoneId).toBe(s.m1.id);
		const page = await listTasks(s.ctx, s.actor, { projectId: s.project.id });
		expect(page.items[0]?.milestoneId).toBe(s.m1.id);
	});

	it("can be created inside a milestone, one by one or in bulk", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Nueva",
			milestoneId: s.m1.id,
		});
		expect(t.milestoneId).toBe(s.m1.id);
		const many = await createTasks(s.ctx, s.actor, [
			{ projectId: s.project.id, title: "A", milestoneId: s.m2.id },
			{ projectId: s.project.id, title: "B" },
		]);
		expect(many.map((m) => m.milestoneId)).toEqual([s.m2.id, null]);
	});

	it("records a milestone event {from, to} on every change and none when unchanged", async () => {
		const s = await setup();
		const t = await s.mk();
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: s.m1.id });
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: s.m1.id });
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: s.m2.id });
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: null });
		expect(await history(s, t.id)).toEqual([
			{ from: null, to: s.m1.id },
			{ from: s.m1.id, to: s.m2.id },
			{ from: s.m2.id, to: null },
		]);
	});

	it("rejects a milestone of another workspace, a closed one and an unknown id", async () => {
		const s = await setup();
		const t = await s.mk();
		const ws2 = await seedWorkspace(s.ctx);
		const foreign = await seedMilestone(s.ctx, {
			workspaceId: ws2.id,
			name: "Alien",
		});
		const closed = await seedMilestone(s.ctx, {
			workspaceId: s.ws.id,
			name: "Closed",
			closedAt: 5,
		});
		for (const id of [foreign.id, closed.id, "nope"]) {
			const err = await rejection(
				updateTask(s.ctx, s.actor, t.id, { milestoneId: id }),
			);
			expect(err?.code).toBe("validation");
			expect(err?.details?.field).toBe("milestoneId");
		}
		const created = await rejection(
			createTask(s.ctx, s.actor, {
				projectId: s.project.id,
				title: "X",
				milestoneId: closed.id,
			}),
		);
		expect(created?.details?.field).toBe("milestoneId");
		expect((await getTaskById(s.ctx, s.actor, t.id)).milestoneId).toBeNull();
	});

	it("keeps a task that is in a milestone that closes later", async () => {
		const s = await setup();
		const t = await s.mk();
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: s.m1.id });
		await s.ctx.db
			.update(milestones)
			.set({ closedAt: 9 })
			.where(eq(milestones.id, s.m1.id));
		const again = await updateTask(s.ctx, s.actor, t.id, { title: "Other" });
		expect(again.milestoneId).toBe(s.m1.id);
	});
});

describe("a guest and milestones", () => {
	it("always gets milestoneId null, in list, detail and activity", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "With a milestone",
			milestoneId: s.m1.id,
		});
		const page = await listTasks(s.ctx, s.guest, { projectId: s.project.id });
		expect(page.items.map((i) => i.milestoneId)).toEqual([null]);
		expect((await getTaskById(s.ctx, s.guest, t.id)).milestoneId).toBeNull();
		await updateTask(s.ctx, s.actor, t.id, { milestoneId: s.m2.id });
		const kinds = (await listActivity(s.ctx, s.guest, t.id)).items.flatMap(
			(i) => (i.type === "event" ? [i.event.kind] : []),
		);
		expect(kinds).not.toContain("milestone");
		const mine = (await listActivity(s.ctx, s.actor, t.id)).items.flatMap(
			(i) => (i.type === "event" ? [i.event.kind] : []),
		);
		expect(mine).toContain("milestone");
	});
});
