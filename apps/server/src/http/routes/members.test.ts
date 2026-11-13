import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type MemberBody = { user: { id: string; email: string }; role: string };
type ErrorBody = { error: { code: string; message: string } };

async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string; slug: string };
	}>("/setup", SETUP_BODY);
	const adminId = setup.body.user.id;
	const ws = setup.body.workspace;
	const bea = await t.addMember({
		workspace: ws.id,
		inviterId: adminId,
		email: "bea@example.com",
	});
	return { t, ana, adminId, ws, bea: bea.client, beaId: bea.user.id };
}

describe("GET /workspaces/:ws/members", () => {
	it("lists the members", async () => {
		const { ana, ws } = await boot();
		const res = await ana.get<MemberBody[]>(`/workspaces/${ws.slug}/members`);
		expect(res.status).toBe(200);
		expect(res.body.map((m) => m.user.email).sort()).toEqual([
			"ana@example.com",
			"bea@example.com",
		]);
	});

	it("does not put hasPassword on other people, but /auth/me has it", async () => {
		const { ana, ws } = await boot();
		const res = await ana.get(`/workspaces/${ws.slug}/members`);
		expect(res.text).not.toContain("hasPassword");
		const me = await ana.get<{ user: { hasPassword: boolean } }>("/auth/me");
		expect(me.body.user.hasPassword).toBe(true);
	});

	it("answers 401 without a session and 404 for an outsider", async () => {
		const { t, ana, ws } = await boot();
		expect(
			(await t.client().get(`/workspaces/${ws.slug}/members`)).status,
		).toBe(401);
		await ana.post("/workspaces", { name: "Otro Espacio" });
		const outsider = await t.addMember({
			workspace: "otro-espacio",
			inviterId: (await ana.get<{ user: { id: string } }>("/auth/me")).body.user
				.id,
			email: "carlos@example.com",
		});
		const res = await outsider.client.get<ErrorBody>(
			`/workspaces/${ws.slug}/members`,
		);
		expect(res.status).toBe(404);
	});
});

describe("PATCH /workspaces/:ws/members/:userId", () => {
	it("changes a role as an admin", async () => {
		const { ana, ws, beaId } = await boot();
		const res = await ana.patch<MemberBody>(
			`/workspaces/${ws.slug}/members/${beaId}`,
			{ role: "guest" },
		);
		expect(res.status).toBe(200);
		expect(res.body.role).toBe("guest");
	});

	it("answers 401 without a session and 403 for a member", async () => {
		const { t, bea, ws, adminId } = await boot();
		const path = `/workspaces/${ws.slug}/members/${adminId}`;
		expect((await t.client().patch(path, { role: "member" })).status).toBe(401);
		expect((await bea.patch(path, { role: "guest" })).status).toBe(403);
	});

	it("answers 409 when demoting the last admin", async () => {
		const { ana, ws, adminId } = await boot();
		const res = await ana.patch<ErrorBody>(
			`/workspaces/${ws.slug}/members/${adminId}`,
			{ role: "member" },
		);
		expect(res.status).toBe(409);
	});
});

describe("DELETE /workspaces/:ws/members/:userId", () => {
	it("removes a member (204)", async () => {
		const { ana, ws, beaId } = await boot();
		const res = await ana.delete(`/workspaces/${ws.slug}/members/${beaId}`);
		expect(res.status).toBe(204);
		const list = await ana.get<MemberBody[]>(`/workspaces/${ws.slug}/members`);
		expect(list.body).toHaveLength(1);
	});

	it("answers 401 without a session", async () => {
		const { t, ws, beaId } = await boot();
		expect(
			(await t.client().delete(`/workspaces/${ws.slug}/members/${beaId}`))
				.status,
		).toBe(401);
	});

	it("answers 409 with the service message for the last admin", async () => {
		const { ana, ws, adminId } = await boot();
		const res = await ana.delete<ErrorBody>(
			`/workspaces/${ws.slug}/members/${adminId}`,
		);
		expect(res.status).toBe(409);
		expect(res.body.error).toEqual({
			code: "conflict",
			message: "El espacio necesita al menos un administrador",
		});
	});
});

describe("POST /workspaces/:ws/leave", () => {
	it("lets a member leave (204)", async () => {
		const { bea, ana, ws } = await boot();
		const res = await bea.post(`/workspaces/${ws.slug}/leave`, {});
		expect(res.status).toBe(204);
		const list = await ana.get<MemberBody[]>(`/workspaces/${ws.slug}/members`);
		expect(list.body).toHaveLength(1);
	});

	it("answers 401 without a session and 409 for the last admin", async () => {
		const { t, ana, ws } = await boot();
		expect(
			(await t.client().post(`/workspaces/${ws.slug}/leave`, {})).status,
		).toBe(401);
		expect((await ana.post(`/workspaces/${ws.slug}/leave`, {})).status).toBe(
			409,
		);
	});
});

describe("POST /workspaces/:ws/members/:userId/password-reset", () => {
	it("returns a one-time link (201) to an instance admin", async () => {
		const { ana, ws, beaId } = await boot();
		const res = await ana.post<{ url: string }>(
			`/workspaces/${ws.slug}/members/${beaId}/password-reset`,
			{},
		);
		expect(res.status).toBe(201);
		expect(res.body.url).toMatch(/^https:\/\/pulso\.test\/reset\//);
	});

	it("answers 404 for an unknown workspace and for a target outside that workspace", async () => {
		const { ana, beaId } = await boot();
		const unknown = await ana.post(
			`/workspaces/no-existe/members/${beaId}/password-reset`,
			{},
		);
		expect(unknown.status).toBe(404);
		await ana.post("/workspaces", { name: "Otro Espacio" });
		const outside = await ana.post<ErrorBody>(
			`/workspaces/otro-espacio/members/${beaId}/password-reset`,
			{},
		);
		expect(outside.status).toBe(404);
		expect(outside.body.error.message).toBe(
			"Esa persona no pertenece a este espacio",
		);
	});

	it("answers 401 without a session and 403 for a non-admin", async () => {
		const { t, bea, ws, adminId } = await boot();
		const path = `/workspaces/${ws.slug}/members/${adminId}/password-reset`;
		expect((await t.client().post(path, {})).status).toBe(401);
		expect((await bea.post(path, {})).status).toBe(403);
	});
});

describe("POST /admin/users/:userId/disable and enable", () => {
	it("disables a user, ending their session, then enables them", async () => {
		const { t, ana, bea, beaId } = await boot();
		expect((await ana.post(`/admin/users/${beaId}/disable`, {})).status).toBe(
			204,
		);
		expect((await bea.get("/auth/me")).status).toBe(401);
		const blocked = await t.client().post("/auth/login", {
			email: "bea@example.com",
			password: SETUP_BODY.password,
		});
		expect(blocked.status).toBe(401);
		expect((await ana.post(`/admin/users/${beaId}/enable`, {})).status).toBe(
			204,
		);
		const back = await t.client().post("/auth/login", {
			email: "bea@example.com",
			password: SETUP_BODY.password,
		});
		expect(back.status).toBe(200);
	});

	it("answers 401 without a session and 403 for a non-admin", async () => {
		const { t, bea, adminId } = await boot();
		expect(
			(await t.client().post(`/admin/users/${adminId}/disable`, {})).status,
		).toBe(401);
		expect((await bea.post(`/admin/users/${adminId}/disable`, {})).status).toBe(
			403,
		);
	});

	it("answers 409 when disabling yourself", async () => {
		const { ana, adminId } = await boot();
		expect((await ana.post(`/admin/users/${adminId}/disable`, {})).status).toBe(
			409,
		);
	});
});
