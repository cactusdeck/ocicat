import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type InvitationBody = { id: string; email: string | null; role: string };
type Created = {
	invitation: InvitationBody;
	url: string | null;
	emailed: boolean;
};
type ErrorBody = {
	error: {
		code: string;
		details?: { retryAfterSeconds?: number; issues?: { path: string[] }[] };
	};
};

const tokenOf = (url: string | null) => {
	if (url === null) throw new Error("no invitation link came back");
	return url.slice(url.lastIndexOf("/") + 1);
};
/** The link in the newest mail to `to`. */
const mailedLink = (
	sent: readonly { to: string; text: string }[],
	to: string,
) =>
	[...sent]
		.reverse()
		.find((m) => m.to === to)
		?.text.match(/https:\/\/\S+\/invite\/\S+/)?.[0] ?? null;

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
	return { t, ana, ws, bea };
}

describe("POST and GET /workspaces/:ws/invitations", () => {
	it("creates an invitation (201, emailed, its link only in the mail) and lists it", async () => {
		const { t, ana, ws } = await boot();
		const res = await ana.post<Created>(`/workspaces/${ws.slug}/invitations`, {
			email: "newcomer@example.com",
			role: "member",
		});
		expect(res.status).toBe(201);
		expect(res.body.invitation).toMatchObject({
			email: "newcomer@example.com",
			role: "member",
		});
		expect(res.body.emailed).toBe(true);
		// The link reaches the address alone: whoever invites never sees it.
		expect(res.body.url).toBeNull();
		const link = mailedLink(t.ctx.sent, "newcomer@example.com");
		expect(link).toMatch(/^https:\/\/ocicat\.test\/invite\//);
		expect(res.text).not.toContain(tokenOf(link));
		const list = await ana.get<InvitationBody[]>(
			`/workspaces/${ws.slug}/invitations`,
		);
		expect(list.status).toBe(200);
		expect(list.body.map((i) => i.id)).toEqual([res.body.invitation.id]);
	});

	it("answers 401 without a session and 403 for a plain member", async () => {
		const { t, bea, ws } = await boot();
		const path = `/workspaces/${ws.slug}/invitations`;
		expect((await t.client().get(path)).status).toBe(401);
		expect((await t.client().post(path, { role: "member" })).status).toBe(401);
		expect((await bea.client.post(path, { role: "member" })).status).toBe(403);
		expect((await bea.client.get(path)).status).toBe(403);
	});

	it("rejects an open admin link with 422 naming the role", async () => {
		const { ana, ws } = await boot();
		const res = await ana.post<ErrorBody>(
			`/workspaces/${ws.slug}/invitations`,
			{
				role: "admin",
			},
		);
		expect(res.status).toBe(422);
		expect(res.body.error.details?.issues?.[0]?.path).toEqual(["role"]);
	});
});

describe("DELETE /invitations/:id", () => {
	it("revokes (204) and the link stops working", async () => {
		const { t, ana, ws } = await boot();
		const created = await ana.post<Created>(
			`/workspaces/${ws.slug}/invitations`,
			{
				role: "member",
			},
		);
		const res = await ana.delete(`/invitations/${created.body.invitation.id}`);
		expect(res.status).toBe(204);
		const preview = await t
			.client()
			.get(`/invitations/by-token/${tokenOf(created.body.url)}`);
		expect(preview.status).toBe(410);
	});

	it("answers 401 without a session and 403 for a member", async () => {
		const { t, ana, bea, ws } = await boot();
		const created = await ana.post<Created>(
			`/workspaces/${ws.slug}/invitations`,
			{
				role: "member",
			},
		);
		const path = `/invitations/${created.body.invitation.id}`;
		expect((await t.client().delete(path)).status).toBe(401);
		expect((await bea.client.delete(path)).status).toBe(403);
	});
});

describe("invitations by token", () => {
	it("previews without a session", async () => {
		const { t, ana, ws } = await boot();
		// No mail this time: the link comes back to be shared by hand.
		t.ctx.mailer = null;
		const created = await ana.post<Created>(
			`/workspaces/${ws.slug}/invitations`,
			{
				email: "newcomer@example.com",
				role: "guest",
			},
		);
		const res = await t
			.client()
			.get<{ workspaceName: string; role: string; accountExists: boolean }>(
				`/invitations/by-token/${tokenOf(created.body.url)}`,
			);
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			workspaceName: "Team One",
			role: "guest",
			accountExists: false,
		});
	});

	it("accepts with a new account: 200, cookie set, no token in the body", async () => {
		const { t, ana, ws } = await boot();
		const created = await ana.post<Created>(
			`/workspaces/${ws.slug}/invitations`,
			{
				role: "member",
			},
		);
		const newcomer = t.client({ ip: "198.51.100.20" });
		const res = await newcomer.post<{
			user: { email: string };
			workspace: { slug: string };
		}>(`/invitations/by-token/${tokenOf(created.body.url)}/accept`, {
			email: "newcomer@example.com",
			name: "Newcomer",
			password: "password of new",
		});
		expect(res.status).toBe(200);
		expect(res.body.user.email).toBe("newcomer@example.com");
		expect(res.res.headers.get("set-cookie")).toContain("HttpOnly");
		expect(res.text).not.toContain("sessionToken");
		expect((await newcomer.get("/auth/me")).status).toBe(200);
	});

	it("accepts with an existing session without a new cookie", async () => {
		const { ana, bea } = await boot();
		await ana.post("/workspaces", { name: "Other Space" });
		const created = await ana.post<Created>(
			"/workspaces/other-space/invitations",
			{
				role: "member",
			},
		);
		const res = await bea.client.post<{ workspace: { slug: string } }>(
			`/invitations/by-token/${tokenOf(created.body.url)}/accept`,
			{},
		);
		expect(res.status).toBe(200);
		expect(res.body.workspace.slug).toBe("other-space");
		expect(res.res.headers.get("set-cookie")).toBeNull();
	});

	it("answers 410 for an unknown token and 422 for a missing name/password", async () => {
		const { t, ana, ws } = await boot();
		expect((await t.client().get("/invitations/by-token/nope")).status).toBe(
			410,
		);
		expect(
			(await t.client().post("/invitations/by-token/nope/accept", {})).status,
		).toBe(410);
		const created = await ana.post<Created>(
			`/workspaces/${ws.slug}/invitations`,
			{
				role: "member",
			},
		);
		const res = await t
			.client()
			.post<ErrorBody>(
				`/invitations/by-token/${tokenOf(created.body.url)}/accept`,
				{
					email: "newcomer@example.com",
				},
			);
		expect(res.status).toBe(422);
	});

	it("is limited to 30 attempts per IP in 15 minutes across preview and accept", async () => {
		const { t } = await boot();
		const c = t.client({ ip: "198.51.100.30" });
		for (let i = 0; i < 15; i++) {
			expect((await c.get("/invitations/by-token/nope")).status).toBe(410);
			expect(
				(await c.post("/invitations/by-token/nope/accept", {})).status,
			).toBe(410);
		}
		const res = await c.get<ErrorBody>("/invitations/by-token/nope");
		expect(res.status).toBe(429);
		expect(res.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
		expect(
			(
				await t
					.client({ ip: "198.51.100.31" })
					.get("/invitations/by-token/nope")
			).status,
		).toBe(410);
	});
});

describe("admin of another workspace", () => {
	it("gets 404 on list and revoke of this workspace's invitations", async () => {
		const { t, ana, ws } = await boot();
		const created = await ana.post<Created>(
			`/workspaces/${ws.slug}/invitations`,
			{
				role: "member",
			},
		);
		const me = await ana.get<{ user: { id: string } }>("/auth/me");
		await ana.post("/workspaces", { name: "Other Space" });
		const other = await t.addMember({
			workspace: "other-space",
			inviterId: me.body.user.id,
			email: "another@example.com",
			role: "admin",
		});
		const list = await other.client.get<ErrorBody>(
			`/workspaces/${ws.slug}/invitations`,
		);
		expect(list.status).toBe(404);
		const revoke = await other.client.delete<ErrorBody>(
			`/invitations/${created.body.invitation.id}`,
		);
		expect(revoke.status).toBe(404);
	});
});
