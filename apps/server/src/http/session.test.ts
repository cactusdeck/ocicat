import { setup } from "@cactusdeck/pulso-core";
import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../testing/client";
import { requireActor, SESSION_COOKIE, setSessionCookie } from "./session";

async function sessionApp(configOverrides = {}) {
	const t = await makeTestApp(configOverrides);
	t.app.get("/api/v1/probe", (c) =>
		c.json({ actor: c.var.actor, email: c.var.user?.email ?? null }),
	);
	t.app.get("/api/v1/guarded", (c) => c.json(requireActor(c.var.actor)));
	t.app.post("/api/v1/cookie", (c) => {
		setSessionCookie(c, t.config, "tok");
		return c.body(null, 204);
	});
	return t;
}

describe("session middleware", () => {
	it("leaves actor null without a cookie", async () => {
		const { client } = await sessionApp();
		const res = await client().get<{ actor: unknown }>("/probe");
		expect(res.body.actor).toBeNull();
	});

	it("resolves the actor from the session cookie with via 'web'", async () => {
		const t = await sessionApp();
		const { sessionToken, user } = await setup(t.ctx, SETUP_BODY);
		const res = await t
			.client()
			.get<{ actor: Record<string, unknown>; email: string }>("/probe", {
				cookie: `${SESSION_COOKIE}=${sessionToken}`,
			});
		expect(res.body.actor).toMatchObject({
			kind: "user",
			userId: user.id,
			via: "web",
		});
		expect(res.body.email).toBe(SETUP_BODY.email);
	});

	it("treats a garbage or expired token as signed out", async () => {
		const t = await sessionApp();
		const { sessionToken } = await setup(t.ctx, SETUP_BODY);
		const garbage = await t
			.client()
			.get<{ actor: unknown }>("/probe", { cookie: `${SESSION_COOKIE}=nope` });
		expect(garbage.body.actor).toBeNull();
		t.ctx.advance(31 * 24 * 60 * 60 * 1000);
		const expired = await t.client().get<{ actor: unknown }>("/probe", {
			cookie: `${SESSION_COOKIE}=${sessionToken}`,
		});
		expect(expired.body.actor).toBeNull();
	});

	it("with several session cookies, the first that is a live session (one planted ahead of the browser's own, from a sibling subdomain or a longer path, hides nothing)", async () => {
		const t = await sessionApp();
		const { sessionToken, user } = await setup(t.ctx, SETUP_BODY);
		const probe = (cookie: string) =>
			t
				.client()
				.get<{ actor: Record<string, unknown> | null }>("/probe", { cookie });
		const behind = await probe(
			`${SESSION_COOKIE}=nope; other=1; ${SESSION_COOKIE}="${sessionToken}"`,
		);
		expect(behind.body.actor).toMatchObject({ kind: "user", userId: user.id });
		// The first live one wins, as before when it was the only one.
		const first = await probe(
			`${SESSION_COOKIE}=${sessionToken}; ${SESSION_COOKIE}=nope`,
		);
		expect(first.body.actor).toMatchObject({ userId: user.id });
		// Only a few are tried: more than that in front of it, signed out.
		const many = Array.from(
			{ length: 4 },
			(_, i) => `${SESSION_COOKIE}=nope${i}`,
		).join("; ");
		const buried = await probe(`${many}; ${SESSION_COOKIE}=${sessionToken}`);
		expect(buried.body.actor).toBeNull();
	});

	it("requireActor answers 401 unauthenticated", async () => {
		const { client } = await sessionApp();
		const res = await client().get("/guarded");
		expect(res.status).toBe(401);
		expect(res.body).toMatchObject({ error: { code: "unauthenticated" } });
	});
});

describe("session cookie attributes", () => {
	it("is HttpOnly, SameSite=Lax, Path=/, 30 days and Secure on https", async () => {
		const { client } = await sessionApp();
		const res = await client().post("/cookie", {});
		const header = res.res.headers.get("set-cookie") ?? "";
		expect(header).toContain("pulso_session=tok");
		expect(header).toContain("HttpOnly");
		expect(header).toContain("SameSite=Lax");
		expect(header).toContain("Path=/");
		expect(header).toContain("Max-Age=2592000");
		expect(header).toContain("Secure");
	});

	it("omits Secure when the public URL is http", async () => {
		const { client } = await sessionApp({ publicUrl: "http://localhost:3000" });
		const res = await client({ origin: "http://localhost:3000" }).post(
			"/cookie",
			{},
		);
		const header = res.res.headers.get("set-cookie") ?? "";
		expect(header).toContain("HttpOnly");
		expect(header).not.toContain("Secure");
	});
});
