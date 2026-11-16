import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projectMembers, tasks } from "../db/schema";
import {
	seedCycle,
	seedMembership,
	seedMilestone,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createMilestone } from "./milestones";
import { cycleProgress } from "./progress";

async function setup() {
	const s = await setupTasks();
	const cycle = await seedCycle(s.ctx, {
		projectId: s.project.id,
		startDate: "2026-11-16",
		endDate: "2026-11-29",
	});
	const put = (status: string, over: Partial<typeof tasks.$inferInsert> = {}) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status(status).id,
			cycleId: cycle.id,
			...over,
		});
	return { ...s, admin: as(s.ana.id), cycle, put };
}

describe("cycleProgress", () => {
	it("is all zero for an empty cycle, with 0 percent", async () => {
		const s = await setup();
		const zero = { unstarted: 0, started: 0, done: 0, canceled: 0 };
		expect(
			await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id }),
		).toEqual({
			tasks: zero,
			points: zero,
			percent: 0,
		});
	});

	it("counts tasks and points by category, a missing estimate being 0 points", async () => {
		const s = await setup();
		await s.put("Por hacer", { estimate: 2 });
		await s.put("Por hacer");
		await s.put("En curso", { estimate: 5 });
		await s.put("En revisión", { estimate: 1 });
		await s.put("Hecho", { estimate: 3 });
		await s.put("Hecho", { estimate: null });
		await s.put("Cancelado", { estimate: 8 });
		const p = await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id });
		expect(p.tasks).toEqual({ unstarted: 2, started: 2, done: 2, canceled: 1 });
		expect(p.points).toEqual({
			unstarted: 2,
			started: 6,
			done: 3,
			canceled: 8,
		});
	});

	it("takes canceled tasks out of the percentage", async () => {
		const s = await setup();
		await s.put("Hecho");
		await s.put("Por hacer");
		await s.put("Cancelado");
		await s.put("Cancelado");
		const p = await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id });
		expect(p.percent).toBe(50);
	});

	it("rounds to a whole number between 0 and 100", async () => {
		const s = await setup();
		await s.put("Hecho");
		await s.put("Por hacer");
		await s.put("Por hacer");
		expect(
			(await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id })).percent,
		).toBe(33);
		await s.put("Hecho");
		await s.put("Hecho");
		expect(
			(await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id })).percent,
		).toBe(60);
	});

	it("is 0 when every task is canceled, never a division by zero", async () => {
		const s = await setup();
		await s.put("Cancelado");
		const p = await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id });
		expect(p.percent).toBe(0);
		expect(p.tasks.canceled).toBe(1);
	});

	it("leaves deleted tasks and tasks of other cycles out", async () => {
		const s = await setup();
		await s.put("Hecho");
		await s.put("Hecho", { deletedAt: 5 });
		const other = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-30",
			endDate: "2026-12-13",
		});
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			cycleId: other.id,
		});
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
		});
		const p = await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id });
		expect(p.tasks).toEqual({ unstarted: 0, started: 0, done: 1, canceled: 0 });
		expect(p.percent).toBe(100);
	});

	it("follows a task that changes status", async () => {
		const s = await setup();
		const t = await s.put("Por hacer");
		await s.ctx.db
			.update(tasks)
			.set({ statusId: s.status("Hecho").id })
			.where(eq(tasks.id, t.id));
		expect(
			(await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id })).tasks.done,
		).toBe(1);
	});

	it("shows a guest the progress but never a stranger", async () => {
		const s = await setup();
		await s.put("Hecho");
		const guest = await seedUser(s.ctx);
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: guest.id,
			role: "guest",
		});
		await s.ctx.db
			.insert(projectMembers)
			.values({ projectId: s.project.id, userId: guest.id, createdAt: 1 });
		expect(
			(await cycleProgress(s.ctx, as(guest.id), { cycleId: s.cycle.id }))
				.percent,
		).toBe(100);
		const stranger = await seedUser(s.ctx);
		expect(
			(
				await rejection(
					cycleProgress(s.ctx, as(stranger.id), { cycleId: s.cycle.id }),
				)
			)?.code,
		).toBe("not_found");
		expect(
			(await rejection(cycleProgress(s.ctx, s.admin, { cycleId: "nope" })))
				?.code,
		).toBe("not_found");
	});

	it("does not mix cycles of other projects", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const oc = await seedCycle(s.ctx, {
			projectId: other.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		await seedTask(s.ctx, {
			projectId: other.project.id,
			statusId: other.statuses[3]?.id ?? "",
			cycleId: oc.id,
		});
		const p = await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id });
		expect(p.tasks.done).toBe(0);
	});
});

describe("progress percentage", () => {
	it("never shows 100 while something is still open: 199 of 200 is 99", async () => {
		const s = await setup();
		await s.put("Por hacer");
		for (let i = 0; i < 199; i++) await s.put("Hecho");
		const p = await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id });
		expect(p.tasks).toMatchObject({ unstarted: 1, done: 199 });
		expect(p.percent).toBe(99);
	});

	it("is 100 only when nothing is left open", async () => {
		const s = await setup();
		await s.put("Hecho");
		await s.put("Cancelado");
		expect(
			(await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id })).percent,
		).toBe(100);
		await s.put("En curso");
		expect(
			(await cycleProgress(s.ctx, s.admin, { cycleId: s.cycle.id })).percent,
		).toBe(50);
	});
});

describe("cycleProgress by milestone", () => {
	it("counts the tasks of the milestone across projects, like a cycle does", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const m = await seedMilestone(s.ctx, {
			workspaceId: s.ws.id,
			name: "Beta",
		});
		const put = (projectId: string, statusId: string) =>
			seedTask(s.ctx, { projectId, statusId, milestoneId: m.id });
		await put(s.project.id, s.status("Hecho").id);
		await put(other.project.id, other.statuses[0]?.id ?? "");
		const p = await cycleProgress(s.ctx, s.admin, { milestoneId: m.id });
		expect(p.tasks).toMatchObject({ done: 1, unstarted: 1 });
		expect(p.percent).toBe(50);
	});

	it("is not_found for a guest, a stranger and an unknown id", async () => {
		const s = await setup();
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Beta" });
		const guest = await seedUser(s.ctx);
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: guest.id,
			role: "guest",
		});
		for (const who of [as(guest.id), as((await seedUser(s.ctx)).id)])
			expect(
				(await rejection(cycleProgress(s.ctx, who, { milestoneId: m.id })))
					?.code,
			).toBe("not_found");
		expect(
			(await rejection(cycleProgress(s.ctx, s.admin, { milestoneId: "nope" })))
				?.code,
		).toBe("not_found");
	});
});
