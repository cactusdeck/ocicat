import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type TeamBody = { id: string; name: string; memberIds: string[] };
type ErrorBody = {
	error: { code: string; details?: { issues?: { path: string[] }[] } };
};

async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string; slug: string };
	}>("/setup", SETUP_BODY);
	const ws = setup.body.workspace;
	const bea = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "bea@example.com",
	});
	const guest = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "guest@example.com",
		role: "guest",
	});
	return { t, ana, ws, bea, guest };
}

async function makeTeam(
	ana: Awaited<ReturnType<typeof boot>>["ana"],
	slug: string,
	name = "Design",
) {
	const res = await ana.post<TeamBody>(`/workspaces/${slug}/teams`, { name });
	expect(res.status).toBe(201);
	return res.body;
}

describe("teams collection", () => {
	it("creates (201) and lists teams", async () => {
		const { ana, bea, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		expect(team.name).toBe("Design");
		const list = await bea.client.get<TeamBody[]>(
			`/workspaces/${ws.slug}/teams`,
		);
		expect(list.status).toBe(200);
		expect(list.body.map((x) => x.id)).toEqual([team.id]);
	});

	it("answers 401 without a session", async () => {
		const { t, ws } = await boot();
		expect((await t.client().get(`/workspaces/${ws.slug}/teams`)).status).toBe(
			401,
		);
		expect(
			(await t.client().post(`/workspaces/${ws.slug}/teams`, { name: "X" }))
				.status,
		).toBe(401);
	});

	it("answers 403 to a member creating, 409 for a duplicate name, 422 for a bad body", async () => {
		const { ana, bea, ws } = await boot();
		const path = `/workspaces/${ws.slug}/teams`;
		expect((await bea.client.post(path, { name: "Mine" })).status).toBe(403);
		await makeTeam(ana, ws.slug);
		expect((await ana.post(path, { name: "Design" })).status).toBe(409);
		const bad = await ana.post<ErrorBody>(path, { name: "" });
		expect(bad.status).toBe(422);
		expect(bad.body.error.details?.issues?.[0]?.path).toEqual(["name"]);
	});
});

describe("PATCH and DELETE /teams/:id", () => {
	it("renames (200) and deletes (204)", async () => {
		const { ana, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		const renamed = await ana.patch<TeamBody>(`/teams/${team.id}`, {
			name: "Producto",
		});
		expect(renamed.status).toBe(200);
		expect(renamed.body.name).toBe("Producto");
		expect((await ana.delete(`/teams/${team.id}`)).status).toBe(204);
		const list = await ana.get<TeamBody[]>(`/workspaces/${ws.slug}/teams`);
		expect(list.body).toEqual([]);
	});

	it("answers 401 without a session and 403 for a member", async () => {
		const { t, ana, bea, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		expect(
			(await t.client().patch(`/teams/${team.id}`, { name: "X" })).status,
		).toBe(401);
		expect((await t.client().delete(`/teams/${team.id}`)).status).toBe(401);
		expect(
			(await bea.client.patch(`/teams/${team.id}`, { name: "Mine" })).status,
		).toBe(403);
		expect((await bea.client.delete(`/teams/${team.id}`)).status).toBe(403);
	});

	it("answers 404 for an unknown team", async () => {
		const { ana } = await boot();
		expect((await ana.delete("/teams/does-not-exist")).status).toBe(404);
	});

	it("hides a team from someone outside its workspace (404)", async () => {
		const { t, ana, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		const me = await ana.get<{ user: { id: string } }>("/auth/me");
		await ana.post("/workspaces", { name: "Other Space" });
		const carlos = await t.addMember({
			workspace: "other-space",
			inviterId: me.body.user.id,
			email: "carlos@example.com",
		});
		expect((await carlos.client.delete(`/teams/${team.id}`)).status).toBe(404);
	});
});

describe("PUT and DELETE /teams/:id/members/:userId", () => {
	it("adds a member (200 with the team) and removes them (204)", async () => {
		const { ana, bea, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		const added = await ana.put<TeamBody>(
			`/teams/${team.id}/members/${bea.user.id}`,
		);
		expect(added.status).toBe(200);
		expect(added.body.memberIds).toEqual([bea.user.id]);
		const removed = await ana.delete(
			`/teams/${team.id}/members/${bea.user.id}`,
		);
		expect(removed.status).toBe(204);
		const list = await ana.get<TeamBody[]>(`/workspaces/${ws.slug}/teams`);
		expect(list.body[0]?.memberIds).toEqual([]);
	});

	it("answers 401 without a session and 403 for a member", async () => {
		const { t, ana, bea, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		const path = `/teams/${team.id}/members/${bea.user.id}`;
		expect((await t.client().put(path)).status).toBe(401);
		expect((await t.client().delete(path)).status).toBe(401);
		expect((await bea.client.put(path)).status).toBe(403);
	});

	it("refuses to put a guest in a team", async () => {
		const { ana, guest, ws } = await boot();
		const team = await makeTeam(ana, ws.slug);
		const res = await ana.put<ErrorBody>(
			`/teams/${team.id}/members/${guest.user.id}`,
		);
		expect([409, 422]).toContain(res.status);
	});
});
