import { describe, expect, it, vi } from "vitest";
import type { ProviderClient, ProviderIdentity } from "../../oauth/providers";
import { TEST_PUBLIC_URL } from "../../testing";
import {
	makeTestApp,
	SETUP_BODY,
	TEST_SESSION_COOKIE,
} from "../../testing/client";
import { sessionCookieName } from "../session";
import { HOST_OAUTH_COOKIE, oauthCookie, sanitizeNext } from "./oauth";

/** The state cookie of a test app at its default (https) public URL. */
const OAUTH = oauthCookie(TEST_PUBLIC_URL).name;

const IDENTITY: ProviderIdentity = {
	providerUserId: "g-1",
	email: SETUP_BODY.email,
	emailVerified: true,
	name: "Ana",
};

function fakeProvider(
	identity: ProviderIdentity | Error = IDENTITY,
): ProviderClient & { exchanged: { code: string; verifier: string }[] } {
	const exchanged: { code: string; verifier: string }[] = [];
	return {
		exchanged,
		createAuthorizationUrl(state, codeVerifier) {
			const url = new URL("https://fake-idp.test/authorize");
			url.searchParams.set("state", state);
			url.searchParams.set("verifier_len", String(codeVerifier.length));
			return url;
		},
		async exchange(code, codeVerifier) {
			exchanged.push({ code, verifier: codeVerifier });
			if (identity instanceof Error) throw identity;
			return identity;
		},
	};
}

type Json = { error: { code: string } };

async function setup(identity?: ProviderIdentity | Error) {
	const provider = fakeProvider(identity);
	const t = await makeTestApp({}, { providers: { google: provider } });
	const owner = t.client();
	const done = await owner.post("/setup", SETUP_BODY);
	expect(done.status).toBe(201);
	return { t, provider };
}

const START = "/auth/oauth/google/start";
const CALLBACK = "/auth/oauth/google/callback";

async function begin(t: Awaited<ReturnType<typeof setup>>["t"], query = "") {
	const c = t.client();
	const res = await c.get(`${START}${query}`);
	const location = new URL(res.res.headers.get("location") ?? "http://none");
	return { c, res, location, state: location.searchParams.get("state") ?? "" };
}

const loc = (r: { res: Response }) => r.res.headers.get("location");

describe("sanitizeNext", () => {
	it.each([
		["/board/1?x=2#h", "/board/1?x=2#h"],
		["/", "/"],
		[undefined, "/"],
		["", "/"],
		["//evil.example", "/"],
		["/\\evil.example", "/"],
		["\\\\evil.example", "/"],
		["https://evil.example", "/"],
		["evil.example", "/"],
		["javascript:alert(1)", "/"],
		["/x://evil", "/"],
		["/a\nb", "/"],
		["/a\tb", "/"],
		[`/${"a".repeat(3000)}`, "/"],
	])("%j -> %j", (input, out) => {
		expect(sanitizeNext(input)).toBe(out);
	});
});

describe("GET /auth/oauth/:provider/start", () => {
	it("redirects to the provider and sets the single-purpose cookie", async () => {
		const { t } = await setup();
		const { res, location, state } = await begin(t, "?next=/board/1");
		expect(res.status).toBe(302);
		expect(location.origin).toBe("https://fake-idp.test");
		expect(state.length).toBeGreaterThanOrEqual(20);
		const cookie = res.res.headers.get("set-cookie") ?? "";
		// https: `__Host-`, so Secure, `Path=/` and no `Domain` (review I1).
		expect(cookie.startsWith("__Host-ocicat_oauth=")).toBe(true);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).toContain("Path=/;");
		expect(cookie).toContain("Max-Age=600");
		expect(cookie).toContain("Secure");
		expect(cookie).not.toMatch(/domain=/i);
		const stored = JSON.parse(
			decodeURIComponent(
				cookie.split(";")[0]?.split("=").slice(1).join("=") ?? "",
			),
		);
		expect(stored).toMatchObject({
			provider: "google",
			state,
			next: "/board/1",
		});
		expect(typeof stored.verifier).toBe("string");
	});

	it("on plain http (localhost) is the plain `ocicat_oauth`, not Secure, on the OAuth routes only", async () => {
		const local = "http://localhost:3000";
		const provider = fakeProvider();
		const t = await makeTestApp(
			{ publicUrl: local },
			{ providers: { google: provider } },
		);
		expect(oauthCookie(local).name).toBe("ocicat_oauth");
		await t.client().post("/setup", SETUP_BODY);
		const c = t.client();
		const res = await c.get(START);
		const cookie = res.res.headers.get("set-cookie") ?? "";
		expect(cookie.startsWith("ocicat_oauth=")).toBe(true);
		expect(cookie).not.toContain("Secure");
		expect(cookie).toContain("Path=/api/v1/auth/oauth");
		const state =
			new URL(res.res.headers.get("location") ?? "").searchParams.get(
				"state",
			) ?? "";
		const back = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(back)).toBe(`${local}/`);
		const cleared = back.res.headers.get("set-cookie") ?? "";
		expect(cleared).toContain("ocicat_oauth=;");
		expect(cleared).toContain("Path=/api/v1/auth/oauth");
		expect(c.cookies.has("ocicat_oauth")).toBe(false);
		// A `__Host-` state cookie is nobody's flow there.
		const again = await c.get(START);
		const value = (again.res.headers.get("set-cookie") ?? "")
			.split(";")[0]
			?.slice("ocicat_oauth=".length);
		const other = t.client();
		other.cookies.set(HOST_OAUTH_COOKIE, value ?? "");
		const s2 =
			new URL(again.res.headers.get("location") ?? "").searchParams.get(
				"state",
			) ?? "";
		const refused = await other.get(`${CALLBACK}?code=abc&state=${s2}`);
		expect(loc(refused)).toBe(`${local}/login?error=expired`);
	});

	it("the name comes from the configured public URL, never from the request", async () => {
		const t = await makeTestApp({}, { providers: { google: fakeProvider() } });
		const res = await t.client().get(START, {
			host: "ocicat.test",
			"x-forwarded-proto": "http",
		});
		expect(
			(res.res.headers.get("set-cookie") ?? "").startsWith(
				"__Host-ocicat_oauth=",
			),
		).toBe(true);
		expect(oauthCookie("https://ocicat.test")).toEqual({
			name: "__Host-ocicat_oauth",
			path: "/",
			secure: true,
		});
	});

	it("answers 404 for a provider with no keys and for an unknown one", async () => {
		const t = await makeTestApp();
		for (const p of ["google", "github", "gitlab"]) {
			const res = await t.client().get<Json>(`/auth/oauth/${p}/start`);
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe("not_found");
		}
		const cb = await t
			.client()
			.get(`/auth/oauth/github/callback?code=a&state=b`);
		expect(cb.status).toBe(404);
	});

	it("builds the provider client from config keys when none is injected", async () => {
		const t = await makeTestApp({
			google: { clientId: "id", clientSecret: "secret" },
		});
		const res = await t.client().get(START);
		expect(res.status).toBe(302);
		const url = new URL(loc(res) ?? "");
		expect(url.origin).toBe("https://accounts.google.com");
		expect(url.searchParams.get("redirect_uri")).toBe(
			"https://ocicat.test/api/v1/auth/oauth/google/callback",
		);
		expect(url.searchParams.get("scope")).toBe("openid email profile");
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
	});

	it("each start gets a fresh state", async () => {
		const { t } = await setup();
		const a = await begin(t);
		const b = await begin(t);
		expect(a.state).not.toBe(b.state);
	});

	it("is rate limited at 30 per 15 minutes per IP", async () => {
		const { t } = await setup();
		const c = t.client();
		for (let i = 0; i < 30; i++) expect((await c.get(START)).status).toBe(302);
		const over = await c.get(START);
		expect(over.status).toBe(429);
		t.clock.now += 15 * 60 * 1000 + 1;
		expect((await c.get(START)).status).toBe(302);
	});
});

describe("GET /auth/oauth/:provider/callback", () => {
	it("signs in a linkable account, sets the session and clears the state cookie", async () => {
		const { t, provider } = await setup();
		const { c, state } = await begin(t, "?next=/board/1");
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(res.status).toBe(302);
		expect(loc(res)).toBe("https://ocicat.test/board/1");
		expect(provider.exchanged).toHaveLength(1);
		expect(provider.exchanged[0]?.code).toBe("abc");
		expect(c.cookies.has(OAUTH)).toBe(false);
		expect(c.cookies.get(TEST_SESSION_COOKIE)).toBeTruthy();
		const me = await c.get<{ user: { email: string } }>("/auth/me");
		expect(me.body.user.email).toBe(SETUP_BODY.email);
		const cleared = res.res.headers.get("set-cookie") ?? "";
		expect(cleared).toContain(`${OAUTH}=;`);
		expect(cleared).toContain("Path=/;");
		expect(cleared).toContain("Secure");
	});

	it("sends the same PKCE verifier it stored", async () => {
		const { t, provider } = await setup();
		const { c, res, state } = await begin(t);
		const stored = JSON.parse(
			decodeURIComponent(c.cookies.get(OAUTH) ?? "null"),
		);
		await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(provider.exchanged[0]?.verifier).toBe(stored.verifier);
		expect(res.status).toBe(302);
	});

	it("a different state redirects to expired, never exchanges, and burns the cookie", async () => {
		const { t, provider } = await setup();
		const { c, state } = await begin(t);
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}x`);
		expect(res.status).toBe(302);
		expect(loc(res)).toBe("https://ocicat.test/login?error=expired");
		expect(provider.exchanged).toHaveLength(0);
		expect(c.cookies.has(OAUTH)).toBe(false);
		expect(c.cookies.has(TEST_SESSION_COOKIE)).toBe(false);
		// the right state no longer works: single use
		const retry = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(retry)).toBe("https://ocicat.test/login?error=expired");
		expect(provider.exchanged).toHaveLength(0);
	});

	it("a missing state parameter is expired", async () => {
		const { t } = await setup();
		const { c } = await begin(t);
		const res = await c.get(`${CALLBACK}?code=abc`);
		expect(loc(res)).toBe("https://ocicat.test/login?error=expired");
	});

	it("without the cookie (or with a garbage one) the attempt expired", async () => {
		const { t } = await setup();
		const none = await t.client().get(`${CALLBACK}?code=abc&state=s`);
		expect(loc(none)).toBe("https://ocicat.test/login?error=expired");
		const badInvite = await t.client().get(`${CALLBACK}?code=abc&state=s`, {
			cookie: `${OAUTH}=${encodeURIComponent(
				JSON.stringify({
					provider: "google",
					state: "s",
					verifier: "v",
					next: "/",
					invite: "bad token/../",
				}),
			)}`,
		});
		expect(loc(badInvite)).toBe("https://ocicat.test/login?error=expired");
		const bad = await t
			.client()
			.get(`${CALLBACK}?code=abc&state=s`, { cookie: `${OAUTH}=%7Bnope` });
		expect(loc(bad)).toBe("https://ocicat.test/login?error=expired");
		const wrongShape = await t.client().get(`${CALLBACK}?code=abc&state=s`, {
			cookie: `${OAUTH}=${encodeURIComponent(JSON.stringify({ state: 5 }))}`,
		});
		expect(loc(wrongShape)).toBe("https://ocicat.test/login?error=expired");
	});

	it("a cookie started for another provider is not accepted", async () => {
		const provider = fakeProvider();
		const t = await makeTestApp(
			{},
			{ providers: { google: provider, github: fakeProvider() } },
		);
		await t.client().post("/setup", SETUP_BODY);
		const { c, state } = await begin(t);
		const res = await c.get(
			`/auth/oauth/github/callback?code=a&state=${state}`,
		);
		expect(loc(res)).toBe("https://ocicat.test/login?error=expired");
		expect(provider.exchanged).toHaveLength(0);
	});

	it("the provider's own error (user denied) is unavailable and leaks no text", async () => {
		const { t, provider } = await setup();
		const { c, state } = await begin(t);
		const res = await c.get(
			`${CALLBACK}?error=access_denied&error_description=secret+words&state=${state}`,
		);
		expect(loc(res)).toBe("https://ocicat.test/login?error=unavailable");
		expect(loc(res)).not.toContain("secret");
		expect(provider.exchanged).toHaveLength(0);
		expect(c.cookies.has(OAUTH)).toBe(false);
	});

	it("a failed code exchange is unavailable and leaks nothing", async () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { t } = await setup(new Error("invalid_grant: SECRET"));
		const { c, state } = await begin(t);
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/login?error=unavailable");
		expect(res.text).not.toContain("SECRET");
		expect(spy.mock.calls.flat().join(" ")).not.toContain("SECRET");
		expect(spy.mock.calls.flat().join(" ")).toContain("Error");
		expect(c.cookies.has(OAUTH)).toBe(false);
		spy.mockRestore();
	});

	it("a missing code is unavailable", async () => {
		const { t } = await setup();
		const { c, state } = await begin(t);
		const res = await c.get(`${CALLBACK}?state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/login?error=unavailable");
	});

	it("an unverified provider email is forbidden and creates no session", async () => {
		const { t } = await setup({ ...IDENTITY, emailVerified: false });
		const { c, state } = await begin(t);
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/login?error=forbidden");
		expect(c.cookies.has(TEST_SESSION_COOKIE)).toBe(false);
	});

	it("a stranger without an invitation is forbidden", async () => {
		const { t } = await setup({
			...IDENTITY,
			providerUserId: "g-2",
			email: "intruso@example.com",
		});
		const { c, state } = await begin(t);
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/login?error=forbidden");
		expect(c.cookies.has(TEST_SESSION_COOKIE)).toBe(false);
	});

	it("an invitation token travels through the cookie and creates the account", async () => {
		const { t } = await setup({
			...IDENTITY,
			providerUserId: "g-2",
			email: "newcomer@example.com",
			name: "Nueva",
		});
		const owner = t.client();
		await owner.post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		const ws = await owner.get<{
			workspaces: { workspace: { slug: string } }[];
		}>("/auth/me");
		const slug = ws.body.workspaces[0]?.workspace.slug;
		const inv = await owner.post<{ url: string }>(
			`/workspaces/${slug}/invitations`,
			{ email: "newcomer@example.com", role: "member", teamIds: [] },
		);
		expect(inv.status).toBe(201);
		const token = inv.body.url.slice(inv.body.url.lastIndexOf("/") + 1);

		const { c, state } = await begin(t, `?invite=${token}`);
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/");
		const me = await c.get<{ user: { email: string } }>("/auth/me");
		expect(me.body.user.email).toBe("newcomer@example.com");
	});

	it("carries the screen's locale through the state cookie to a new account", async () => {
		const { t } = await setup({
			...IDENTITY,
			providerUserId: "g-2",
			email: "newcomer@example.com",
			name: "Nueva",
		});
		const owner = t.client();
		await owner.post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		const ws = await owner.get<{
			workspaces: { workspace: { slug: string } }[];
		}>("/auth/me");
		const slug = ws.body.workspaces[0]?.workspace.slug;
		const inv = await owner.post<{ url: string }>(
			`/workspaces/${slug}/invitations`,
			{ role: "member", teamIds: [] },
		);
		const token = inv.body.url.slice(inv.body.url.lastIndexOf("/") + 1);
		const { c, state } = await begin(t, `?invite=${token}&locale=en`);
		await c.get(`${CALLBACK}?code=abc&state=${state}`);
		const me = await c.get<{ user: { locale: string } }>("/auth/me");
		expect(me.body.user.locale).toBe("en");
	});

	it("ignores an unknown locale on start", async () => {
		const { t } = await setup({
			...IDENTITY,
			providerUserId: "g-2",
			email: "newcomer@example.com",
			name: "Nueva",
		});
		const owner = t.client();
		await owner.post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		const ws = await owner.get<{
			workspaces: { workspace: { slug: string } }[];
		}>("/auth/me");
		const slug = ws.body.workspaces[0]?.workspace.slug;
		const inv = await owner.post<{ url: string }>(
			`/workspaces/${slug}/invitations`,
			{ role: "member", teamIds: [] },
		);
		const token = inv.body.url.slice(inv.body.url.lastIndexOf("/") + 1);
		const { c, state } = await begin(t, `?invite=${token}&locale=fr`);
		await c.get(`${CALLBACK}?code=abc&state=${state}`);
		const me = await c.get<{ user: { locale: string } }>("/auth/me");
		expect(me.body.user.locale).toBe("en");
	});

	it("a dead invitation redirects with expired", async () => {
		const { t } = await setup({
			...IDENTITY,
			providerUserId: "g-2",
			email: "newcomer@example.com",
		});
		const { c, state } = await begin(t, "?invite=not-a-real-token");
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/login?error=expired");
	});

	it("an open-redirect next ends at /", async () => {
		const { t } = await setup();
		const { c, state } = await begin(t, "?next=//evil.example");
		const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
		expect(loc(res)).toBe("https://ocicat.test/");
	});

	it("callback shares the 30 per 15 minutes limit and redirects when exceeded", async () => {
		const { t } = await setup();
		const c = t.client();
		for (let i = 0; i < 30; i++) await c.get(`${CALLBACK}?code=a&state=b`);
		const over = await c.get(`${CALLBACK}?code=a&state=b`);
		expect(over.status).toBe(302);
		expect(loc(over)).toBe("https://ocicat.test/login?error=unavailable");
	});

	describe("a state cookie planted by a sibling subdomain (review I1)", () => {
		const EVA: ProviderIdentity = {
			providerUserId: "g-eva",
			email: "eva@example.com",
			emailVerified: true,
			name: "Eva",
		};

		/** The first pair of the `Set-Cookie` line that starts a flow: its value only. */
		const stateValueOf = (res: { res: Response }) => {
			const pair =
				(res.res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
			return pair.slice(pair.indexOf("=") + 1);
		};

		/**
		 * Ana (the owner, signed in by password) and Eva, whose account came in by
		 * Google through an invitation. Eva then starts a flow in her own browser
		 * and keeps what a sibling subdomain would plant: the state cookie's value
		 * and the state of the URL the provider sends back.
		 */
		async function attack(publicUrl?: string) {
			const provider = fakeProvider(EVA);
			const t = await makeTestApp(publicUrl ? { publicUrl } : {}, {
				providers: { google: provider },
			});
			expect((await t.client().post("/setup", SETUP_BODY)).status).toBe(201);
			const ana = t.client();
			await ana.post("/auth/login", {
				email: SETUP_BODY.email,
				password: SETUP_BODY.password,
			});
			const ws = await ana.get<{
				workspaces: { workspace: { slug: string } }[];
			}>("/auth/me");
			const slug = ws.body.workspaces[0]?.workspace.slug;
			const inv = await ana.post<{ url: string }>(
				`/workspaces/${slug}/invitations`,
				{ email: EVA.email, role: "member", teamIds: [] },
			);
			const token = inv.body.url.slice(inv.body.url.lastIndexOf("/") + 1);
			const joined = await begin(t, `?invite=${token}`);
			await joined.c.get(`${CALLBACK}?code=abc&state=${joined.state}`);
			const evaMe = await joined.c.get<{ user: { email: string } }>("/auth/me");
			expect(evaMe.body.user.email).toBe(EVA.email);
			const eva = await begin(t);
			return {
				t,
				ana,
				planted: stateValueOf(eva.res),
				state: eva.state,
				session: sessionCookieName(t.config.publicUrl),
			};
		}

		it("https: Ana, signed in, with Eva's flow planted as a plain `ocicat_oauth`, stays Ana", async () => {
			const { ana, planted, state, session } = await attack();
			expect(planted).not.toBe("");
			const before = ana.cookies.get(session);
			ana.cookies.set("ocicat_oauth", planted);
			const res = await ana.get(`${CALLBACK}?code=abc&state=${state}`);
			expect(loc(res)).toBe("https://ocicat.test/login?error=expired");
			expect(
				res.res.headers.getSetCookie().some((l) => l.startsWith(`${session}=`)),
				"no session cookie is set",
			).toBe(false);
			expect(ana.cookies.get(session) === before, "Ana's cookie kept").toBe(
				true,
			);
			const me = await ana.get<{ user: { email: string } }>("/auth/me");
			expect(me.status).toBe(200);
			expect(me.body.user.email).toBe(SETUP_BODY.email);
		});

		it("https: a browser with no session and Eva's flow planted as a plain `ocicat_oauth` is signed in as nobody", async () => {
			const { t, planted, state, session } = await attack();
			const nobody = t.client();
			nobody.cookies.set("ocicat_oauth", planted);
			const res = await nobody.get(`${CALLBACK}?code=abc&state=${state}`);
			expect(loc(res)).toBe("https://ocicat.test/login?error=expired");
			expect(nobody.cookies.has(session)).toBe(false);
			expect((await nobody.get("/auth/me")).status).toBe(401);
		});

		it("http (localhost): the state cookie is the plain `ocicat_oauth`, so a planted one is still read there", async () => {
			const local = "http://localhost:3000";
			const { ana, planted, state, session } = await attack(local);
			expect(session).toBe("ocicat_session");
			ana.cookies.set("ocicat_oauth", planted);
			const res = await ana.get(`${CALLBACK}?code=abc&state=${state}`);
			expect(loc(res)).toBe(`${local}/`);
			const me = await ana.get<{ user: { email: string } }>("/auth/me");
			expect(me.body.user.email).toBe(EVA.email);
		});
	});

	describe("with an invitation and an existing account", () => {
		async function invite(
			t: Awaited<ReturnType<typeof setup>>["t"],
			body: Record<string, unknown>,
		) {
			const owner = t.client();
			await owner.post("/auth/login", {
				email: SETUP_BODY.email,
				password: SETUP_BODY.password,
			});
			const me = await owner.get<{
				workspaces: { workspace: { slug: string } }[];
			}>("/auth/me");
			const slug = me.body.workspaces[0]?.workspace.slug;
			const inv = await owner.post<{ url: string }>(
				`/workspaces/${slug}/invitations`,
				{
					role: "member",
					teamIds: [],
					...body,
				},
			);
			return inv.body.url.slice(inv.body.url.lastIndexOf("/") + 1);
		}

		it("an existing account is sent to the invite page, never joined by the link alone", async () => {
			const { t } = await setup();
			const token = await invite(t, {});
			const { c, state } = await begin(t, `?invite=${token}&next=/board/1`);
			const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
			expect(loc(res)).toBe(
				`https://ocicat.test/invite/${encodeURIComponent(token)}`,
			);
			expect(c.cookies.get(TEST_SESSION_COOKIE)).toBeTruthy();
		});

		it("not applied: goes to the invite page with the cookie's token, encoded", async () => {
			const { t } = await setup();
			const token = await invite(t, { email: "another@example.com" });
			const { c, state } = await begin(t, `?invite=${token}&next=/board/1`);
			const res = await c.get(`${CALLBACK}?code=abc&state=${state}`);
			expect(loc(res)).toBe(
				`https://ocicat.test/invite/${encodeURIComponent(token)}`,
			);
			expect(c.cookies.get(TEST_SESSION_COOKIE)).toBeTruthy();
		});
	});
});
