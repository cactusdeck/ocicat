import { setup } from "@cactusdeck/pulso-core";
import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY } from "../testing/client";
import {
	clearSessionCookie,
	HOST_SESSION_COOKIE,
	PLAIN_SESSION_COOKIE,
	requireActor,
	SESSION_COOKIE_NAMES,
	sessionCookieName,
	setSessionCookie,
} from "./session";

const SESSION_COOKIE = HOST_SESSION_COOKIE;
const LOCAL = "http://localhost:3000";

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
	t.app.post("/api/v1/uncookie", (c) => {
		clearSessionCookie(c, t.config);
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
		expect(header.startsWith("__Host-ocicat_session=tok;")).toBe(true);
		expect(header).not.toContain("Domain");
		expect(header).toContain("HttpOnly");
		expect(header).toContain("SameSite=Lax");
		expect(header).toContain("Path=/");
		expect(header).toContain("Max-Age=2592000");
		expect(header).toContain("Secure");
	});

	it("https sets __Host-ocicat_session; http sets ocicat_session", async () => {
		const secure = await sessionApp();
		const onHttps =
			(await secure.client().post("/cookie", {})).res.headers.get(
				"set-cookie",
			) ?? "";
		expect(onHttps.split(";")[0]).toBe("__Host-ocicat_session=tok");
		const plain = await sessionApp({ publicUrl: LOCAL });
		const onHttp =
			(
				await plain.client({ origin: LOCAL }).post("/cookie", {})
			).res.headers.get("set-cookie") ?? "";
		expect(onHttp.split(";")[0]).toBe("ocicat_session=tok");
	});

	it("omits Secure when the public URL is http", async () => {
		const { client } = await sessionApp({ publicUrl: "http://localhost:3000" });
		const res = await client({ origin: "http://localhost:3000" }).post(
			"/cookie",
			{},
		);
		const header = res.res.headers.get("set-cookie") ?? "";
		expect(header.startsWith("ocicat_session=tok;")).toBe(true);
		expect(header).toContain("HttpOnly");
		expect(header).not.toContain("Secure");
	});
});

describe("the session cookie's name follows the public URL", () => {
	it("is __Host-ocicat_session on https and ocicat_session on http, decided by the configured URL only", () => {
		expect(sessionCookieName("https://pulso.example.com")).toBe(
			"__Host-ocicat_session",
		);
		expect(sessionCookieName("https://pulso.example.com:8443")).toBe(
			HOST_SESSION_COOKIE,
		);
		expect(sessionCookieName(LOCAL)).toBe("ocicat_session");
		expect(sessionCookieName("http://127.0.0.1:3000")).toBe(
			PLAIN_SESSION_COOKIE,
		);
		expect([...SESSION_COOKIE_NAMES].sort()).toEqual([
			"__Host-ocicat_session",
			"ocicat_session",
		]);
	});

	it("on https a session under the plain name is nobody's", async () => {
		const t = await sessionApp();
		const { sessionToken } = await setup(t.ctx, SETUP_BODY);
		const res = await t.client().get<{ actor: unknown }>("/probe", {
			cookie: `${PLAIN_SESSION_COOKIE}=${sessionToken}`,
		});
		expect(res.body.actor).toBeNull();
	});

	it("on https plain cookies planted ahead hide nothing: neither junk nor another person's live session", async () => {
		const t = await sessionApp();
		const { sessionToken, user, workspace } = await setup(t.ctx, SETUP_BODY);
		const eva = await t.addMember({
			workspace: workspace.id,
			inviterId: user.id,
			email: "eva@example.com",
		});
		const evaToken = eva.client.cookies.get(SESSION_COOKIE) ?? "";
		expect(evaToken).not.toBe("");
		const junk = Array.from(
			{ length: 6 },
			(_, i) => `${PLAIN_SESSION_COOKIE}=junk${i}`,
		);
		for (const planted of [
			junk,
			[`${PLAIN_SESSION_COOKIE}=${evaToken}`],
			[...junk, `${PLAIN_SESSION_COOKIE}=${evaToken}`],
		]) {
			const res = await t
				.client()
				.get<{ actor: { userId: string } | null }>("/probe", {
					cookie: [...planted, `${SESSION_COOKIE}=${sessionToken}`].join("; "),
				});
			expect(res.body.actor?.userId === user.id).toBe(true);
		}
	});

	it("on http the plain name is the session, as before", async () => {
		const t = await sessionApp({ publicUrl: LOCAL });
		const { sessionToken, user } = await setup(t.ctx, SETUP_BODY);
		const c = t.client({ origin: LOCAL });
		const plain = await c.get<{ actor: { userId: string } | null }>("/probe", {
			cookie: `${PLAIN_SESSION_COOKIE}=${sessionToken}`,
		});
		expect(plain.body.actor?.userId === user.id).toBe(true);
		const prefixed = await c.get<{ actor: unknown }>("/probe", {
			cookie: `${HOST_SESSION_COOKIE}=${sessionToken}`,
		});
		expect(prefixed.body.actor).toBeNull();
	});

	it("clearing on https expires the __Host- cookie and a stale plain one; on http only the plain one", async () => {
		const https = await sessionApp();
		const lines = (await https.client().post("/uncookie", {})).res.headers
			.getSetCookie()
			.map((l) => l.split(";").map((a) => a.trim()));
		expect(lines.map((l) => l[0]).sort()).toEqual([
			"__Host-ocicat_session=",
			"ocicat_session=",
		]);
		for (const l of lines) {
			expect(l).toContain("Max-Age=0");
			expect(l).toContain("Path=/");
			expect(l).toContain("Secure");
		}
		const http = await sessionApp({ publicUrl: LOCAL });
		const plain = (
			await http.client({ origin: LOCAL }).post("/uncookie", {})
		).res.headers.getSetCookie();
		expect(plain.map((l) => l.split(";")[0])).toEqual(["ocicat_session="]);
	});
});
