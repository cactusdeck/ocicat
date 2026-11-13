import type {
	PersonDTO,
	ProjectAccessDTO,
	ProjectDetailDTO,
	ProjectDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

describe("project routes", () => {
	it("creates, lists (with ?archived=1), gets by id and by key, updates", async () => {
		const { ana, bea, ws, open, secret } = await bootWork();
		const created = await ana.post<ProjectDetailDTO>(
			`/workspaces/${ws.id}/projects`,
			{ name: "Web", key: "WEB" },
		);
		expect(created.status).toBe(201);

		const list = await ana.get<ProjectDTO[]>(`/workspaces/${ws.id}/projects`);
		expect(list.body.map((p) => p.key).sort()).toEqual(["OPN", "SEC", "WEB"]);
		const beaList = await bea.client.get<ProjectDTO[]>(
			`/workspaces/${ws.id}/projects`,
		);
		expect(beaList.body.map((p) => p.key).sort()).toEqual(["OPN", "WEB"]);

		const byKey = await ana.get<ProjectDetailDTO>(
			`/workspaces/${ws.slug}/projects/WEB`,
		);
		const byId = await ana.get<ProjectDetailDTO>(
			`/workspaces/${ws.slug}/projects/${created.body.id}`,
		);
		expect(byKey.body.id).toBe(byId.body.id);

		const patched = await ana.patch<ProjectDTO>(`/projects/${open.id}`, {
			name: "Renombrado",
		});
		expect(patched.status).toBe(200);
		expect(patched.body.name).toBe("Renombrado");

		const arch = await ana.post<ProjectDTO>(`/projects/${open.id}/archive`);
		expect(arch.status).toBe(200);
		expect(arch.body.archivedAt).not.toBeNull();
		const live = await ana.get<ProjectDTO[]>(`/workspaces/${ws.id}/projects`);
		expect(live.body.map((p) => p.key)).not.toContain("OPN");
		const archived = await ana.get<ProjectDTO[]>(
			`/workspaces/${ws.id}/projects?archived=1`,
		);
		expect(archived.body.map((p) => p.key)).toContain("OPN");
		const un = await ana.post<ProjectDTO>(`/projects/${open.id}/unarchive`);
		expect(un.body.archivedAt).toBeNull();
		expect(secret.key).toBe("SEC");
	});

	it("?archived= accepts 1/true/0/false and rejects anything else", async () => {
		const { ana, ws, open } = await bootWork();
		await ana.post(`/projects/${open.id}/archive`);
		const keys = async (q: string) =>
			(
				await ana.get<ProjectDTO[]>(`/workspaces/${ws.id}/projects${q}`)
			).body.map((p) => p.key);
		expect(await keys("?archived=true")).toContain("OPN");
		expect(await keys("?archived=1")).toContain("OPN");
		expect(await keys("?archived=false")).not.toContain("OPN");
		expect(await keys("?archived=0")).not.toContain("OPN");
		const bad = await ana.get<{
			error: { details?: { field?: string; valid?: string[] } };
		}>(`/workspaces/${ws.id}/projects?archived=yes`);
		expect(bad.status).toBe(422);
		expect(bad.body.error.details?.field).toBe("archived");
		expect(bad.body.error.details?.valid).toEqual(["1", "true", "0", "false"]);
	});

	it("reads and replaces access; lists people", async () => {
		const { ana, bea, secret } = await bootWork();
		const before = await ana.get<ProjectAccessDTO>(
			`/projects/${secret.id}/access`,
		);
		expect(before.body.visibility).toBe("restricted");
		const put = await ana.put<ProjectAccessDTO>(
			`/projects/${secret.id}/access`,
			{
				visibility: "restricted",
				teamIds: [],
				memberIds: [bea.user.id],
			},
		);
		expect(put.status).toBe(200);
		expect(put.body.memberIds).toEqual([bea.user.id]);
		const people = await bea.client.get<PersonDTO[]>(
			`/projects/${secret.id}/people`,
		);
		expect(people.status).toBe(200);
		expect(people.body.map((p) => p.id)).toContain(bea.user.id);
	});

	it("a guest with a grant cannot manage (403); without one the project is 404", async () => {
		const { ana, gus, open } = await bootWork();
		const patch = { name: "X" };
		expect((await gus.client.patch(`/projects/${open.id}`, patch)).status).toBe(
			404,
		);
		await ana.put(`/projects/${open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [gus.user.id],
		});
		expect((await gus.client.patch(`/projects/${open.id}`, patch)).status).toBe(
			403,
		);
	});
});
