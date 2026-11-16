import { describe, expect, it } from "vitest";
import { projectMembers } from "../db/schema";
import { seedMembership, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { getProject, updateProject } from "./projects";

describe("a project's cycle settings", () => {
	it("starts with cycles off and two weeks, and does not expose currentCycleId", async () => {
		const s = await setupTasks();
		const p = await getProject(s.ctx, as(s.ana.id), s.ws.slug, "PUL");
		expect(p.cyclesEnabled).toBe(false);
		expect(p.cycleWeeks).toBe(2);
		expect("currentCycleId" in p).toBe(false);
	});

	it("turns cycles on and sets the duration, announcing an update", async () => {
		const s = await setupTasks();
		const admin = as(s.ana.id);
		await updateProject(s.ctx, admin, s.project.id, {
			cyclesEnabled: true,
			cycleWeeks: 4,
		});
		const p = await getProject(s.ctx, admin, s.ws.slug, "PUL");
		expect([p.cyclesEnabled, p.cycleWeeks]).toEqual([true, 4]);
		expect(
			s.ctx.published.flatMap((i) =>
				i.event.type === "project" ? [i.event.op] : [],
			),
		).toEqual(["updated"]);
		await updateProject(s.ctx, admin, s.project.id, { cyclesEnabled: false });
		const off = await getProject(s.ctx, admin, s.ws.slug, "PUL");
		expect([off.cyclesEnabled, off.cycleWeeks]).toEqual([false, 4]);
	});

	it("rejects a duration outside 1 to 8 weeks, naming cycleWeeks", async () => {
		const s = await setupTasks();
		for (const weeks of [0, 9, 1.5]) {
			const err = await rejection(
				updateProject(s.ctx, as(s.ana.id), s.project.id, { cycleWeeks: weeks }),
			);
			expect(err?.code).toBe("validation");
			expect(err?.details?.field).toBe("cycleWeeks");
		}
	});

	it("only someone who manages the project changes it", async () => {
		const s = await setupTasks();
		const guest = await seedUser(s.ctx, { name: "Gus" });
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: guest.id,
			role: "guest",
		});
		await s.ctx.db
			.insert(projectMembers)
			.values({ projectId: s.project.id, userId: guest.id, createdAt: 1 });
		const err = await rejection(
			updateProject(s.ctx, as(guest.id), s.project.id, { cyclesEnabled: true }),
		);
		expect(err?.code).toBe("forbidden");
	});
});
