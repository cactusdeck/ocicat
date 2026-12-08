import { schema } from "@cactusdeck/pulso-core";
import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type ErrorBody = { error: { code: string; message: string } };
type AdminUser = {
	id: string;
	email: string | null;
	hasPassword: boolean;
	isInstanceAdmin: boolean;
	workspaceCount: number;
};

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

describe("admin routes: who may call them", () => {
	it("answer 401 without a session and 403 to anyone who is not an instance admin", async () => {
		const { t, bea, beaId, adminId, ws } = await boot();
		const routes: [string, string, unknown?][] = [
			["get", "/admin/users"],
			[
				"put",
				`/admin/users/${adminId}/instance-admin`,
				{ isInstanceAdmin: false },
			],
			["post", `/admin/users/${adminId}/disable`, {}],
			["post", `/admin/users/${adminId}/enable`, {}],
			["post", `/admin/users/${beaId}/password-reset`, {}],
			["get", "/admin/workspaces"],
			["post", `/admin/workspaces/${ws.slug}/claim`, {}],
		];
		const send = (
			c: ReturnType<typeof t.client>,
			[m, path, body]: (typeof routes)[number],
		) =>
			m === "get"
				? c.get(path)
				: m === "put"
					? c.put(path, body)
					: c.post(path, body);
		for (const r of routes) {
			expect((await send(t.client(), r)).status, `anon ${r[1]}`).toBe(401);
			const res = await send(bea, r);
			expect(res.status, `member ${r[1]}`).toBe(403);
		}
		// A workspace admin is still not an instance admin.
		const wsAdmin = await t.addMember({
			workspace: ws.id,
			inviterId: adminId,
			email: "wsadmin@example.com",
			role: "admin",
		});
		for (const r of routes)
			expect((await send(wsAdmin.client, r)).status, `wsadmin ${r[1]}`).toBe(
				403,
			);
	});
});

describe("GET /admin/users", () => {
	it("lists everyone and includes hasPassword here", async () => {
		const { ana, beaId } = await boot();
		const res = await ana.get<AdminUser[]>("/admin/users");
		expect(res.status).toBe(200);
		expect(res.text).toContain("hasPassword");
		const bea = res.body.find((u) => u.id === beaId);
		expect(bea).toMatchObject({ email: "bea@example.com", workspaceCount: 1 });
	});
});

describe("PUT /admin/users/:userId/instance-admin", () => {
	it("promotes, then refuses to leave the installation without an admin", async () => {
		const { ana, adminId, beaId } = await boot();
		const up = await ana.put<AdminUser>(
			`/admin/users/${beaId}/instance-admin`,
			{ isInstanceAdmin: true },
		);
		expect(up.status).toBe(200);
		expect(up.body.isInstanceAdmin).toBe(true);
		const down = await ana.put(`/admin/users/${beaId}/instance-admin`, {
			isInstanceAdmin: false,
		});
		expect(down.status).toBe(200);
		const last = await ana.put<ErrorBody>(
			`/admin/users/${adminId}/instance-admin`,
			{ isInstanceAdmin: false },
			{ "accept-language": "es" },
		);
		expect(last.status).toBe(409);
		expect(last.body.error.message).toBe(
			"La instalación necesita al menos un administrador",
		);
	});

	it("answers 422 for a disabled account and for a bad body", async () => {
		const { ana, beaId } = await boot();
		await ana.post(`/admin/users/${beaId}/disable`, {});
		const res = await ana.put<
			ErrorBody & { error: { details: { field: string } } }
		>(`/admin/users/${beaId}/instance-admin`, { isInstanceAdmin: true });
		expect(res.status).toBe(422);
		expect(res.body.error.details.field).toBe("userId");
		expect(
			(
				await ana.put(`/admin/users/${beaId}/instance-admin`, {
					isInstanceAdmin: "yes",
				})
			).status,
		).toBe(422);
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

	it("answers 409 when disabling yourself", async () => {
		const { ana, adminId } = await boot();
		expect((await ana.post(`/admin/users/${adminId}/disable`, {})).status).toBe(
			409,
		);
	});
});

describe("POST /admin/users/:userId/password-reset", () => {
	it("returns the link once (201) and the link works", async () => {
		const { t, ana, beaId } = await boot();
		const res = await ana.post<{ url: string }>(
			`/admin/users/${beaId}/password-reset`,
			{},
		);
		expect(res.status).toBe(201);
		expect(res.body.url).toMatch(/^https:\/\/pulso\.test\/reset\//);
		const token = res.body.url.slice(res.body.url.lastIndexOf("/") + 1);
		const confirm = await t.client().post("/auth/password-reset/confirm", {
			token,
			password: "another long password",
		});
		expect(confirm.status).toBe(204);
	});

	it("answers 404 for an unknown person and 422 for yourself", async () => {
		const { ana, adminId } = await boot();
		expect(
			(await ana.post("/admin/users/ghost/password-reset", {})).status,
		).toBe(404);
		expect(
			(await ana.post(`/admin/users/${adminId}/password-reset`, {})).status,
		).toBe(422);
	});
});

describe("GET /admin/workspaces and POST /admin/workspaces/:ws/claim", () => {
	it("counts, then a claim makes the caller admin of a space they are not in", async () => {
		const { t, ana, adminId } = await boot();
		const other = await t.addMember({
			workspace: "team-one",
			inviterId: adminId,
			email: "carlos@example.com",
		});
		await t.ctx.db
			.insert(schema.workspaces)
			.values({ id: "w-alien", slug: "alien", name: "Alien", createdAt: 1 });
		await t.ctx.db.insert(schema.memberships).values({
			workspaceId: "w-alien",
			userId: other.user.id,
			role: "admin",
			createdAt: 1,
		});
		const list =
			await ana.get<
				{
					workspace: { slug: string };
					activeAdminCount: number;
					memberCount: number;
				}[]
			>("/admin/workspaces");
		expect(list.status).toBe(200);
		expect(list.body.find((w) => w.workspace.slug === "alien")).toMatchObject({
			memberCount: 1,
			activeAdminCount: 1,
		});
		expect((await ana.get("/workspaces/alien/members")).status).toBe(200);
		expect((await ana.post("/admin/workspaces/alien/claim", {})).status).toBe(
			204,
		);
		const after =
			await ana.get<{ workspace: { slug: string }; memberCount: number }[]>(
				"/admin/workspaces",
			);
		expect(
			after.body.find((w) => w.workspace.slug === "alien")?.memberCount,
		).toBe(2);
		expect(
			(await ana.post("/admin/workspaces/does-not-exist/claim", {})).status,
		).toBe(404);
	});
});
