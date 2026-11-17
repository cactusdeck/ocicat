import { createTask } from "@cactusdeck/pulso-core";
import type { RoadmapDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

describe("GET /workspaces/:ws/roadmap", () => {
	it("returns the epics per readable project and the open milestones", async () => {
		const { t, ana, admin, ws, open, secret } = await bootWork();
		await createTask(t.ctx, admin, {
			projectId: open.id,
			title: "Lanzamiento",
			type: "epic",
			startDate: "2026-03-03",
			dueDate: "2026-03-28",
		});
		await createTask(t.ctx, admin, {
			projectId: secret.id,
			title: "Epica secreta",
			type: "epic",
		});
		await ana.post(`/workspaces/${ws.slug}/milestones`, {
			name: "Beta",
			targetDate: "2026-06-01",
		});
		const res = await ana.get<RoadmapDTO>(`/workspaces/${ws.slug}/roadmap`);
		expect(res.status).toBe(200);
		expect(res.body.projects.map((p) => p.project.key).sort()).toEqual([
			"OPN",
			"SEC",
		]);
		const opn = res.body.projects.find((p) => p.project.key === "OPN");
		expect(opn?.epics[0]).toMatchObject({
			title: "Lanzamiento",
			startDate: "2026-03-03",
		});
		expect(res.body.milestones.map((m) => m.name)).toEqual(["Beta"]);
	});

	it("gives a member only the projects they read, and a guest no milestones and no project they were not given", async () => {
		const { t, ana, admin, ws, bea, gus, secret } = await bootWork();
		await createTask(t.ctx, admin, {
			projectId: secret.id,
			title: "Epica secreta",
			type: "epic",
		});
		await ana.post(`/workspaces/${ws.slug}/milestones`, { name: "Beta" });
		const url = `/workspaces/${ws.slug}/roadmap`;
		const member = await bea.client.get<RoadmapDTO>(url);
		expect(member.status).toBe(200);
		expect(JSON.stringify(member.body)).not.toContain("secreta");
		expect(member.body.milestones).toHaveLength(1);
		const guest = await gus.client.get<RoadmapDTO>(url);
		expect(guest.status).toBe(200);
		expect(guest.body.milestones).toEqual([]);
		expect(JSON.stringify(guest.body)).not.toContain("secreta");
	});

	it("answers 404 to a stranger and to an invented slug alike", async () => {
		const { t, ana, admin, ws } = await bootWork();
		const other = await ana.post<{ id: string }>("/workspaces", {
			name: "Otro espacio",
		});
		const stranger = await t.addMember({
			workspace: other.body.id,
			inviterId: admin.userId,
			email: "sam@example.com",
		});
		const real = await stranger.client.get(`/workspaces/${ws.slug}/roadmap`);
		const fake = await stranger.client.get("/workspaces/no-such-slug/roadmap");
		expect([real.status, fake.status]).toEqual([404, 404]);
		expect(real.body).toEqual(fake.body);
	});
});
