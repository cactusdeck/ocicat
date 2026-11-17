import { describe, expect, it } from "vitest";
import { projectMembers } from "../db/schema";
import {
	seedMembership,
	seedMilestone,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listRoadmap } from "./roadmap";

async function setup() {
	const s = await setupTasks();
	const guestUser = await seedUser(s.ctx, { name: "Gus" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guestUser.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guestUser.id, createdAt: 1 });
	const epic = (over: Record<string, unknown> = {}) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			type: "epic",
			title: "Épica",
			...over,
		});
	return {
		...s,
		admin: as(s.ana.id),
		member: as(s.bob.id),
		guest: as(guestUser.id),
		epic,
	};
}

describe("listRoadmap", () => {
	it("lists the epics of each readable project with dates, ref and progress of their tasks", async () => {
		const s = await setup();
		const e = await s.epic({
			title: "Lanzamiento",
			startDate: "2026-03-03",
			dueDate: "2026-03-28",
		});
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Hecho").id,
			epicId: e.id,
		});
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			epicId: e.id,
		});
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			type: "story",
		});
		const road = await listRoadmap(s.ctx, s.member, s.ws.slug);
		expect(road.projects).toHaveLength(1);
		expect(road.projects[0]?.project).toMatchObject({ key: "PUL" });
		expect(road.projects[0]?.epics).toEqual([
			{
				ref: `PUL-${e.number}`,
				title: "Lanzamiento",
				startDate: "2026-03-03",
				dueDate: "2026-03-28",
				progress: expect.objectContaining({ percent: 50 }),
			},
		]);
	});

	it("keeps epics without dates, skips deleted ones and projects with no epics, and counts no deleted task", async () => {
		const s = await setup();
		await s.epic({ title: "Sin fechas" });
		await s.epic({ title: "Borrada", deletedAt: 5 });
		await seedProject(s.ctx, { workspaceId: s.ws.id, key: "VAC" });
		const road = await listRoadmap(s.ctx, s.admin, s.ws.id);
		expect(road.projects.map((p) => p.project.key)).toEqual(["PUL"]);
		expect(road.projects[0]?.epics.map((x) => x.title)).toEqual(["Sin fechas"]);
		expect(road.projects[0]?.epics[0]).toMatchObject({
			startDate: null,
			dueDate: null,
		});
	});

	it("caps a project at 200 epics", async () => {
		const s = await setup();
		for (let i = 0; i < 205; i++) await s.epic({ title: `E${i}` });
		const road = await listRoadmap(s.ctx, s.admin, s.ws.id);
		expect(road.projects[0]?.epics).toHaveLength(200);
	});

	it("shows open milestones with progress, none closed", async () => {
		const s = await setup();
		await seedMilestone(s.ctx, {
			workspaceId: s.ws.id,
			name: "Beta",
			targetDate: "2026-06-01",
		});
		await seedMilestone(s.ctx, {
			workspaceId: s.ws.id,
			name: "Vieja",
			closedAt: 3,
		});
		await seedMilestone(s.ctx, { workspaceId: s.ws.id, name: "Sin fecha" });
		const road = await listRoadmap(s.ctx, s.member, s.ws.id);
		expect(road.milestones.map((m) => m.name)).toEqual(["Beta", "Sin fecha"]);
		expect(road.milestones[0]?.progress.percent).toBe(0);
	});

	it("hides projects the person cannot read and, for a guest, every milestone without a hint", async () => {
		const s = await setup();
		await s.epic({ title: "Visible" });
		const secret = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		await seedTask(s.ctx, {
			projectId: secret.project.id,
			statusId: secret.statuses[0]?.id ?? "",
			type: "epic",
			title: "Secreta",
		});
		await seedMilestone(s.ctx, { workspaceId: s.ws.id, name: "Interno" });
		const guest = await listRoadmap(s.ctx, s.guest, s.ws.id);
		expect(guest.milestones).toEqual([]);
		expect(guest.projects.map((p) => p.project.key)).toEqual(["PUL"]);
		expect(JSON.stringify(guest)).not.toContain("Secreta");
		expect(JSON.stringify(guest)).not.toContain("Interno");
	});

	it("answers not_found to a stranger, same as for an invented slug", async () => {
		const s = await setup();
		const stranger = as((await seedUser(s.ctx)).id);
		const a = await rejection(listRoadmap(s.ctx, stranger, s.ws.slug));
		const b = await rejection(listRoadmap(s.ctx, stranger, "no-such-slug"));
		expect(a?.code).toBe("not_found");
		expect(b?.code).toBe("not_found");
		expect(a?.message).toBe(b?.message);
	});
});
