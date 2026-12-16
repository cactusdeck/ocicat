import { createHash, randomBytes } from "node:crypto";
import type {
	ConsentRequestDTO,
	TokenDTO,
	TokenResponse,
} from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { runMaintenance } from "../../jobs";
import { bearer, mintToken } from "../../testing/bearer";
import {
	makeTestApp,
	SETUP_BODY,
	type TestApp,
	type TestClient,
} from "../../testing/client";
import { bootWork } from "../../testing/work";
import { sanitizeNext } from "./oauth";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

type OAuthErr = { error: string; error_description?: string };

function pkce() {
	const verifier = randomBytes(32).toString("base64url");
	return {
		verifier,
		challenge: createHash("sha256").update(verifier).digest("base64url"),
	};
}

async function register(
	t: TestApp,
	over: Record<string, unknown> = {},
	ip = "198.51.100.7",
) {
	const res = await t
		.client({ origin: null, ip })
		.post<{ client_id: string }>("/oauth/register", {
			client_name: "Claude",
			redirect_uris: [REDIRECT],
			...over,
		});
	expect(res.status).toBe(201);
	return res.body.client_id;
}

function authorizeQuery(
	clientId: string,
	challenge: string,
	over: Record<string, string | undefined> = {},
) {
	const q: Record<string, string | undefined> = {
		response_type: "code",
		client_id: clientId,
		redirect_uri: REDIRECT,
		code_challenge: challenge,
		code_challenge_method: "S256",
		state: "st 1&x",
		...over,
	};
	const p = new URLSearchParams();
	for (const [k, v] of Object.entries(q)) if (v !== undefined) p.set(k, v);
	return `/oauth/authorize?${p.toString()}`;
}

/** A booted instance with Ana (admin, signed in), a guest and a registered client. */
async function boot() {
	const w = await bootWork();
	const clientId = await register(w.t);
	const pair = pkce();
	const anon = () => w.t.client({ origin: null, ip: "198.51.100.9" });
	/** authorize -> consent redirect -> request_id. */
	const requestFor = async (
		who: TestClient,
		over: Record<string, string | undefined> = {},
	) => {
		const res = await who.get(authorizeQuery(clientId, pair.challenge, over));
		const location = res.res.headers.get("location") ?? "";
		return {
			res,
			location,
			id: new URL(location, "https://x").searchParams.get("request_id") ?? "",
		};
	};
	const decide = (who: TestClient, body: Record<string, unknown>) =>
		who.post<{ redirect: string } | { error: { code: string } }>(
			"/oauth2/consent/decision",
			body,
		);
	const getCode = async (
		who: TestClient,
		over: Record<string, unknown> = {},
		authz: Record<string, string | undefined> = {},
	) => {
		const { id } = await requestFor(who, authz);
		const res = await decide(who, {
			request_id: id,
			decision: "allow",
			workspaceId: w.ws.id,
			scope: "write",
			projectIds: null,
			...over,
		});
		const redirect = (res.body as { redirect?: string }).redirect ?? "";
		return {
			res,
			code: redirect ? (new URL(redirect).searchParams.get("code") ?? "") : "",
		};
	};
	const token = (o: Record<string, string>, who = anon()) =>
		who.post<TokenResponse & OAuthErr>("/oauth/token", form(o), FORM);
	const exchange = (code: string, over: Record<string, string> = {}) =>
		token({
			grant_type: "authorization_code",
			code,
			code_verifier: pair.verifier,
			redirect_uri: REDIRECT,
			client_id: clientId,
			...over,
		});
	const refresh = (rt: string, over: Record<string, string> = {}) =>
		token({
			grant_type: "refresh_token",
			refresh_token: rt,
			client_id: clientId,
			...over,
		});
	return {
		...w,
		clientId,
		pair,
		anon,
		requestFor,
		decide,
		getCode,
		token,
		exchange,
		refresh,
	};
}

describe("POST /oauth/register", () => {
	it("registers a public client: 201, RFC 7591 body, no-store, CORS", async () => {
		const t = await makeTestApp();
		const res = await t
			.client({ origin: "https://claude.ai" })
			.post<Record<string, unknown>>("/oauth/register", {
				client_name: "Claude",
				redirect_uris: [REDIRECT],
				token_endpoint_auth_method: "none",
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				logo_uri: "https://claude.ai/logo.png",
			});
		expect(res.status).toBe(201);
		expect(res.body).toMatchObject({
			client_name: "Claude",
			redirect_uris: [REDIRECT],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		});
		expect(typeof res.body.client_id).toBe("string");
		expect(res.body).not.toHaveProperty("client_secret");
		expect(res.res.headers.get("cache-control")).toBe("no-store");
		expect(res.res.headers.get("access-control-allow-origin")).toBe("*");
		const pre = await t
			.client()
			.request("OPTIONS", "/oauth/register", undefined, {
				origin: "https://claude.ai",
				"access-control-request-method": "POST",
				"access-control-request-headers": "content-type",
			});
		expect(pre.status).toBe(204);
		expect(pre.res.headers.get("access-control-allow-origin")).toBe("*");
	});

	it("answers bad metadata in RFC 7591 JSON, and does not need a session", async () => {
		const t = await makeTestApp();
		const anon = t.client({ origin: null });
		const badUri = await anon.post<OAuthErr>("/oauth/register", {
			client_name: "X",
			redirect_uris: ["http://evil.example/cb"],
		});
		expect(badUri.status).toBe(400);
		expect(badUri.body.error).toBe("invalid_redirect_uri");
		const noName = await anon.post<OAuthErr>("/oauth/register", {
			redirect_uris: [REDIRECT],
		});
		expect(noName.status).toBe(400);
		expect(noName.body.error).toBe("invalid_client_metadata");
		const junk = await anon.post<OAuthErr>("/oauth/register", "not json", {
			"content-type": "application/json",
		});
		expect(junk.status).toBe(400);
		expect(junk.body.error).toBe("invalid_client_metadata");
	});

	it("allows 20 registrations per IP per hour", async () => {
		const t = await makeTestApp();
		const anon = t.client({ origin: null, ip: "198.51.100.50" });
		const other = t.client({ origin: null, ip: "198.51.100.51" });
		const body = { client_name: "X", redirect_uris: [REDIRECT] };
		for (let i = 0; i < 20; i++)
			expect((await anon.post("/oauth/register", body)).status).toBe(201);
		const over = await anon.post("/oauth/register", body);
		expect(over.status).toBe(429);
		expect(over.res.headers.get("retry-after")).not.toBeNull();
		expect((await other.post("/oauth/register", body)).status).toBe(201);
		t.clock.now += 60 * 60 * 1000 + 1;
		expect((await anon.post("/oauth/register", body)).status).toBe(201);
	});

	it("checks the network first: a refused network spends no address budget", async () => {
		const t = await makeTestApp();
		const body = { client_name: "X", redirect_uris: [REDIRECT] };
		for (let i = 0; i < 60; i++)
			t.limits.registerNetwork.hit("2001:db8:7::/48");
		const before = t.limits.register.size();
		for (let i = 1; i <= 5; i++)
			expect(
				(
					await t
						.client({ origin: null, ip: `2001:db8:7:${i}::1` })
						.post("/oauth/register", body)
				).status,
			).toBe(429);
		expect(t.limits.register.size()).toBe(before);
	});

	it("a registration refused by the address limit gives the network its count back", async () => {
		const t = await makeTestApp();
		const body = { client_name: "X", redirect_uris: [REDIRECT] };
		const from = (ip: string) => t.client({ origin: null, ip });
		for (let i = 0; i < 20; i++)
			expect(
				(await from("198.51.100.60").post("/oauth/register", body)).status,
			).toBe(201);
		for (let i = 0; i < 40; i++)
			expect(
				(await from("198.51.100.60").post("/oauth/register", body)).status,
			).toBe(429);
		// The network has used 20 of its 60: two more addresses register 20 each.
		for (const ip of ["198.51.100.61", "198.51.100.62"])
			for (let i = 0; i < 20; i++)
				expect((await from(ip).post("/oauth/register", body)).status).toBe(201);
		expect(
			(await from("198.51.100.63").post("/oauth/register", body)).status,
		).toBe(429);
	});

	it("allows 60 registrations per network (IPv6 /48, IPv4 /24) per hour", async () => {
		const t = await makeTestApp();
		const body = { client_name: "X", redirect_uris: [REDIRECT] };
		const from = (ip: string) => t.client({ origin: null, ip });
		for (const net of ["2001:db8:7:", "198.51.100."]) {
			const at = (n: number) =>
				net.includes(":") ? `${net}${n}::1` : `${net}${n}`;
			for (let a = 1; a <= 3; a++)
				for (let i = 0; i < 20; i++)
					expect((await from(at(a)).post("/oauth/register", body)).status).toBe(
						201,
					);
			const over = await from(at(4)).post("/oauth/register", body);
			expect(over.status).toBe(429);
			expect(over.res.headers.get("retry-after")).not.toBeNull();
		}
		// Another network is not affected.
		expect(
			(await from("2001:db8:8:1::1").post("/oauth/register", body)).status,
		).toBe(201);
		expect(
			(await from("203.0.113.9").post("/oauth/register", body)).status,
		).toBe(201);
	});
});

describe("GET /oauth/authorize", () => {
	it("shows its own error page (never a redirect) for an unknown client or an unregistered redirect_uri", async () => {
		const s = await boot();
		const pair = pkce();
		for (const [what, url] of [
			["unknown client", authorizeQuery("nope", pair.challenge)],
			[
				"redirect not registered",
				authorizeQuery(s.clientId, pair.challenge, {
					redirect_uri: "https://evil.example/cb",
				}),
			],
			[
				"trailing slash differs",
				authorizeQuery(s.clientId, pair.challenge, {
					redirect_uri: `${REDIRECT}/`,
				}),
			],
			[
				"case differs",
				authorizeQuery(s.clientId, pair.challenge, {
					redirect_uri: REDIRECT.toUpperCase(),
				}),
			],
			["no client_id", "/oauth/authorize?response_type=code"],
			[
				"no redirect_uri",
				authorizeQuery(s.clientId, pair.challenge, { redirect_uri: undefined }),
			],
		] as const) {
			const res = await s.ana.get(url);
			expect(res.status, what).toBe(400);
			expect(res.res.headers.get("location"), what).toBeNull();
			expect(res.res.headers.get("content-type"), what).toContain("text/html");
			expect(res.text, what).not.toContain("evil.example");
		}
	});

	it("says its error page in the browser's language, English without one", async () => {
		const s = await boot();
		const pair = pkce();
		const url = authorizeQuery("nope", pair.challenge);
		// Opened by navigation: the browser, not the app, sets the header.
		const browser = s.anon();
		const es = await browser.get(url, { "accept-language": "es-EC" });
		expect(es.status).toBe(400);
		expect(es.text).toContain('<html lang="es">');
		expect(es.text).toContain("No se pudo conectar");
		const en = await browser.get(url);
		expect(en.status).toBe(400);
		expect(en.text).toContain('<html lang="en">');
		expect(en.text).toContain("Could not connect");
		expect(en.res.headers.get("content-language")).toBe("en");
		expect(en.res.headers.get("vary")).toContain("Accept-Language");
	});

	it("words error_description in English whatever the browser's language", async () => {
		const s = await boot();
		for (const headers of [{}, { "accept-language": "es" }] as Record<
			string,
			string
		>[]) {
			const res = await s.ana.get(
				authorizeQuery(s.clientId, s.pair.challenge, {
					response_type: "token",
				}),
				headers,
			);
			expect(res.status).toBe(302);
			expect(res.res.headers.get("location")).toContain(
				"error_description=Only%20response_type%3Dcode",
			);
		}
	});

	it("reports protocol errors by redirecting to the registered redirect_uri with the state", async () => {
		const s = await boot();
		const cases: [Record<string, string | undefined>, string][] = [
			[{ response_type: "token" }, "unsupported_response_type"],
			[{ code_challenge: undefined }, "invalid_request"],
			[{ code_challenge_method: "plain" }, "invalid_request"],
			[{ code_challenge_method: undefined }, "invalid_request"],
			[{ code_challenge: "short" }, "invalid_request"],
			[{ resource: "https://other.example/mcp" }, "invalid_target"],
		];
		for (const [over, error] of cases) {
			const res = await s.ana.get(
				authorizeQuery(s.clientId, s.pair.challenge, over),
			);
			expect(res.status, JSON.stringify(over)).toBe(302);
			const url = new URL(res.res.headers.get("location") ?? "");
			expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
			expect(url.searchParams.get("error")).toBe(error);
			expect(url.searchParams.get("state")).toBe("st 1&x");
			expect(url.searchParams.get("code")).toBeNull();
		}
	});

	it("accepts resource only when it is this server's MCP URL", async () => {
		const s = await boot();
		const ok = await s.requestFor(s.ana, {
			resource: "https://ocicat.test/mcp",
		});
		expect(ok.location).toMatch(/^\/oauth\/consent\?request_id=/);
		const bad = await s.requestFor(s.ana, {
			resource: "https://ocicat.test/other",
		});
		expect(bad.location).toContain("error=invalid_target");
	});

	it("without a session goes to /login with a next that returns to authorize", async () => {
		const s = await boot();
		const url = authorizeQuery(s.clientId, s.pair.challenge, {
			scope: "read write",
		});
		const res = await s.anon().get(url);
		expect(res.status).toBe(302);
		const location = res.res.headers.get("location") ?? "";
		expect(location.startsWith("/login?next=")).toBe(true);
		const next = new URL(location, "https://x").searchParams.get("next") ?? "";
		expect(sanitizeNext(next)).toBe(next);
		expect(next.startsWith("/oauth/authorize?")).toBe(true);
		const back = new URL(next, "https://ocicat.test").searchParams;
		expect(back.get("client_id")).toBe(s.clientId);
		expect(back.get("redirect_uri")).toBe(REDIRECT);
		expect(back.get("state")).toBe("st 1&x");
		expect(back.get("scope")).toBe("read write");
		expect(res.res.headers.get("cache-control")).toBe("no-store");
	});

	it("after logging in, the same URL leads to the consent screen", async () => {
		const s = await boot();
		const person = s.t.client({ ip: "198.51.100.77" });
		const first = await person.get(
			authorizeQuery(s.clientId, s.pair.challenge),
		);
		const next =
			new URL(
				first.res.headers.get("location") ?? "",
				"https://x",
			).searchParams.get("next") ?? "";
		const login = await person.post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		expect(login.status).toBe(200);
		const second = await person.get(next);
		expect(second.status).toBe(302);
		expect(second.res.headers.get("location")).toMatch(
			/^\/oauth\/consent\?request_id=/,
		);
	});

	it("with a session redirects to the SPA consent screen carrying only a request_id", async () => {
		const s = await boot();
		const { res, location, id } = await s.requestFor(s.ana);
		expect(res.status).toBe(302);
		expect(location).toMatch(/^\/oauth\/consent\?request_id=[^&]+$/);
		expect(id.length).toBeGreaterThan(20);
		expect(location).not.toContain(REDIRECT);
		expect(location).not.toContain(s.pair.challenge);
		expect(res.res.headers.get("cache-control")).toBe("no-store");
	});
});

describe("consent: GET /api/v1/oauth2/consent and POST .../decision", () => {
	it("returns the client name AND the redirect domain, and only the person's workspaces", async () => {
		const s = await boot();
		const { id } = await s.requestFor(s.ana, { scope: "read" });
		const res = await s.ana.get<ConsentRequestDTO>(
			`/oauth2/consent?request_id=${encodeURIComponent(id)}`,
		);
		expect(res.status).toBe(200);
		expect(res.body.client.name).toBe("Claude");
		expect(res.body.redirectHost).toBe("claude.ai");
		expect(res.body.maxScope).toBe("read");
		expect(res.body.workspaces.map((w) => w.id)).toEqual([s.ws.id]);
		expect(res.body.workspaces[0]?.projects.map((p) => p.key).sort()).toEqual([
			"OPN",
			"SEC",
		]);
		expect(res.res.headers.get("cache-control")).toBe("no-store");
		// Bea cannot see the restricted project in the list.
		const bea = await s.requestFor(s.bea.client);
		const beaInfo = await s.bea.client.get<ConsentRequestDTO>(
			`/oauth2/consent?request_id=${encodeURIComponent(bea.id)}`,
		);
		expect(beaInfo.body.workspaces[0]?.projects.map((p) => p.key)).toEqual([
			"OPN",
		]);
		// A guest's workspace cannot grant write.
		const guest = await s.requestFor(s.gus.client);
		const guestInfo = await s.gus.client.get<ConsentRequestDTO>(
			`/oauth2/consent?request_id=${encodeURIComponent(guest.id)}`,
		);
		expect(guestInfo.body.workspaces[0]?.canWrite).toBe(false);
	});

	it("needs the cookie session: 401 anonymous, 403 with a Bearer token, 422 for someone else's request", async () => {
		const s = await boot();
		const { id } = await s.requestFor(s.ana);
		const q = `/oauth2/consent?request_id=${encodeURIComponent(id)}`;
		expect((await s.anon().get(q)).status).toBe(401);
		const pat = await mintToken(s.ana, s.ws.id);
		const viaToken = await s.anon().get(q, bearer(pat.token));
		expect(viaToken.status).toBe(403);
		const viaTokenPost = await s
			.anon()
			.post(
				"/oauth2/consent/decision",
				{ request_id: id, decision: "deny" },
				bearer(pat.token),
			);
		expect(viaTokenPost.status).toBe(403);
		const other = await s.bea.client.get(q);
		expect(other.status).toBe(422);
		expect((await s.ana.get("/oauth2/consent?request_id=junk")).status).toBe(
			422,
		);
		expect((await s.ana.get("/oauth2/consent")).status).toBe(422);
	});

	it("the decision without a valid Origin is refused (403) and issues nothing", async () => {
		const s = await boot();
		const { id } = await s.requestFor(s.ana);
		const body = {
			request_id: id,
			decision: "allow",
			workspaceId: s.ws.id,
			scope: "write",
		};
		const noOrigin = await s.ana.post("/oauth2/consent/decision", body, {
			origin: "",
		});
		expect([403]).toContain(noOrigin.status);
		const evil = await s.ana.post("/oauth2/consent/decision", body, {
			origin: "https://evil.example",
		});
		expect(evil.status).toBe(403);
		const cookieOnly = s.t.client({ origin: null });
		for (const [k, v] of s.ana.cookies) cookieOnly.cookies.set(k, v);
		const noHeader = await cookieOnly.post("/oauth2/consent/decision", body);
		expect(noHeader.status).toBe(403);
		const get = await s.ana.get(`/oauth2/consent/decision`);
		expect(get.status).toBe(404);
		// Nothing was issued: the same request still works from the right origin.
		const ok = await s.decide(s.ana, body);
		expect(ok.status).toBe(200);
	});

	it("allow returns the redirect with code and untouched state; deny returns access_denied", async () => {
		const s = await boot();
		const { id } = await s.requestFor(s.ana);
		const allow = await s.decide(s.ana, {
			request_id: id,
			decision: "allow",
			workspaceId: s.ws.id,
			scope: "read",
			projectIds: [s.open.id],
		});
		expect(allow.status).toBe(200);
		const url = new URL((allow.body as { redirect: string }).redirect);
		expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
		expect(url.searchParams.get("code")).toMatch(/.{20,}/);
		expect(url.searchParams.get("state")).toBe("st 1&x");
		const again = await s.requestFor(s.ana);
		const deny = await s.decide(s.ana, {
			request_id: again.id,
			decision: "deny",
		});
		const d = new URL((deny.body as { redirect: string }).redirect);
		expect(d.searchParams.get("error")).toBe("access_denied");
		expect(d.searchParams.get("state")).toBe("st 1&x");
	});

	it("rejects a guest asking for write (403), a foreign workspace (404), more scope than requested (422), a forged id", async () => {
		const s = await boot();
		const g = await s.requestFor(s.gus.client);
		const guestWrite = await s.decide(s.gus.client, {
			request_id: g.id,
			decision: "allow",
			workspaceId: s.ws.id,
			scope: "write",
		});
		expect(guestWrite.status).toBe(403);
		const guestRead = await s.decide(s.gus.client, {
			request_id: g.id,
			decision: "allow",
			workspaceId: s.ws.id,
			scope: "read",
		});
		expect(guestRead.status).toBe(200);
		const a = await s.requestFor(s.ana);
		expect(
			(
				await s.decide(s.ana, {
					request_id: a.id,
					decision: "allow",
					workspaceId: "nope",
					scope: "read",
				})
			).status,
		).toBe(404);
		const ro = await s.requestFor(s.ana, { scope: "read" });
		expect(
			(
				await s.decide(s.ana, {
					request_id: ro.id,
					decision: "allow",
					workspaceId: s.ws.id,
					scope: "write",
				})
			).status,
		).toBe(422);
		expect(
			(
				await s.decide(s.ana, {
					request_id: `${a.id}A`,
					decision: "allow",
					workspaceId: s.ws.id,
					scope: "read",
				})
			).status,
		).toBe(422);
		expect(
			(await s.decide(s.ana, { request_id: a.id, decision: "allow" })).status,
		).toBe(422);
	});

	it("an expired request id answers 410", async () => {
		const s = await boot();
		const { id } = await s.requestFor(s.ana);
		s.t.ctx.advance(10 * 60_000 + 1);
		const res = await s.ana.get(
			`/oauth2/consent?request_id=${encodeURIComponent(id)}`,
		);
		expect(res.status).toBe(410);
	});
});

describe("POST /oauth/token (authorization_code)", () => {
	it("full flow with PKCE: the access token works as a Bearer, scoped, listed by the client's name", async () => {
		const s = await boot();
		const { code } = await s.getCode(s.ana, {
			scope: "read",
			projectIds: [s.open.id],
		});
		const res = await s.exchange(code);
		expect(res.status).toBe(200);
		expect(res.res.headers.get("content-type")).toContain("application/json");
		expect(res.res.headers.get("cache-control")).toBe("no-store");
		expect(res.res.headers.get("pragma")).toBe("no-cache");
		expect(res.res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.body).toMatchObject({
			token_type: "Bearer",
			expires_in: 3600,
			scope: "read",
		});
		expect(res.body.access_token).toMatch(/^ocicat_oat_/);
		expect(res.body.refresh_token).toMatch(/^ocicat_ort_/);

		const anon = s.anon();
		const workspaces = await anon.get<{ id: string }[]>(
			"/workspaces",
			bearer(res.body.access_token),
		);
		expect(workspaces.status).toBe(200);
		expect(workspaces.body.map((w) => w.id)).toEqual([s.ws.id]);
		const projects = await anon.get<{ key: string }[]>(
			`/workspaces/${s.ws.id}/projects`,
			bearer(res.body.access_token),
		);
		expect(projects.body.map((p) => p.key)).toEqual(["OPN"]);
		// read scope: no writes.
		const write = await anon.post(
			"/tasks",
			{ projectId: s.open.id, title: "x" },
			bearer(res.body.access_token),
		);
		expect(write.status).toBe(403);
		// A refresh token is not a credential for the API.
		expect(
			(await anon.get("/workspaces", bearer(res.body.refresh_token ?? "")))
				.status,
		).toBe(401);
		// It shows up in the person's token list under the client's name.
		const list = await s.ana.get<TokenDTO[]>(`/workspaces/${s.ws.id}/tokens`);
		expect(list.body).toHaveLength(1);
		expect(list.body[0]).toMatchObject({
			kind: "oauth",
			clientName: "Claude",
			name: "Claude",
			scope: "read",
			projectIds: [s.open.id],
		});
		expect(list.text).not.toContain(res.body.access_token.slice(-32));
	});

	it("accepts a JSON body too", async () => {
		const s = await boot();
		const { code } = await s.getCode(s.ana);
		const res = await s.anon().post<TokenResponse>("/oauth/token", {
			grant_type: "authorization_code",
			code,
			code_verifier: s.pair.verifier,
			redirect_uri: REDIRECT,
			client_id: s.clientId,
		});
		expect(res.status).toBe(200);
	});

	it("a reused code is invalid_grant and what it issued stops working", async () => {
		const s = await boot();
		const { code } = await s.getCode(s.ana);
		const first = await s.exchange(code);
		expect(first.status).toBe(200);
		const again = await s.exchange(code);
		expect(again.status).toBe(400);
		expect(again.body.error).toBe("invalid_grant");
		expect(again.res.headers.get("cache-control")).toBe("no-store");
		expect(
			(await s.anon().get("/workspaces", bearer(first.body.access_token)))
				.status,
		).toBe(401);
	});

	it("wrong verifier, other redirect_uri and a plain challenge are invalid_grant", async () => {
		const s = await boot();
		const bad = pkce().verifier;
		for (const over of [
			{ code_verifier: bad },
			{ redirect_uri: `${REDIRECT}/` },
			{ redirect_uri: "https://claude.ai/other" },
		] as Record<string, string>[]) {
			const { code } = await s.getCode(s.ana);
			const res = await s.exchange(code, over);
			expect(res.status, JSON.stringify(over)).toBe(400);
			expect(res.body.error).toBe("invalid_grant");
		}
		// plain: /authorize refuses it up front, and a code can never be made from it.
		const plain = await s.ana.get(
			authorizeQuery(s.clientId, s.pair.verifier, {
				code_challenge_method: "plain",
			}),
		);
		expect(plain.res.headers.get("location")).toContain(
			"error=invalid_request",
		);
	});

	it("RFC 6749 JSON errors: invalid_client 401, invalid_request, unsupported_grant_type, invalid_target", async () => {
		const s = await boot();
		const { code } = await s.getCode(s.ana);
		const unknown = await s.exchange(code, { client_id: "nope" });
		expect(unknown.status).toBe(401);
		expect(unknown.body.error).toBe("invalid_client");
		const missing = await s.token({
			grant_type: "authorization_code",
			client_id: s.clientId,
		});
		expect(missing.status).toBe(400);
		expect(missing.body.error).toBe("invalid_request");
		const pw = await s.token({ grant_type: "password", client_id: s.clientId });
		expect(pw.status).toBe(400);
		expect(pw.body.error).toBe("unsupported_grant_type");
		const none = await s.token({});
		expect(none.body.error).toBe("invalid_request");
		const wrongResource = await s.exchange(code, {
			resource: "https://other.example/mcp",
		});
		expect(wrongResource.status).toBe(400);
		expect(wrongResource.body.error).toBe("invalid_target");
		const okResource = await s.exchange(code, {
			resource: "https://ocicat.test/mcp",
		});
		expect(okResource.status).toBe(200);
		const wrongType = await s.anon().post<OAuthErr>("/oauth/token", "x", {
			"content-type": "text/plain",
		});
		expect(wrongType.status).toBe(400);
		expect(wrongType.body.error).toBe("invalid_request");
	});

	it("does not read or set cookies and ignores a cookie session", async () => {
		const s = await boot();
		const { code } = await s.getCode(s.ana);
		const res = await s.token(
			{
				grant_type: "authorization_code",
				code,
				code_verifier: s.pair.verifier,
				redirect_uri: REDIRECT,
				client_id: s.clientId,
			},
			s.ana,
		);
		expect(res.status).toBe(200);
		expect(res.res.headers.getSetCookie()).toEqual([]);
	});
});

describe("refresh tokens", () => {
	it("rotate: the old one dies, the row stays one", async () => {
		const s = await boot();
		const first = await s.exchange((await s.getCode(s.ana)).code);
		s.t.ctx.advance(30 * 60_000);
		const next = await s.refresh(first.body.refresh_token ?? "");
		expect(next.status).toBe(200);
		expect(next.body.access_token).not.toBe(first.body.access_token);
		expect(next.body.refresh_token).not.toBe(first.body.refresh_token);
		const anon = s.anon();
		expect(
			(await anon.get("/workspaces", bearer(first.body.access_token))).status,
		).toBe(401);
		expect(
			(await anon.get("/workspaces", bearer(next.body.access_token))).status,
		).toBe(200);
		const list = await s.ana.get<TokenDTO[]>(`/workspaces/${s.ws.id}/tokens`);
		expect(list.body).toHaveLength(1);
		expect(list.body[0]?.revokedAt).toBeNull();
	});

	it("reusing a used refresh token revokes the whole family", async () => {
		const s = await boot();
		const first = await s.exchange((await s.getCode(s.ana)).code);
		const next = await s.refresh(first.body.refresh_token ?? "");
		// Past the 30 s grace window a retry is no longer a lost answer.
		s.t.ctx.advance(31_000);
		const reuse = await s.refresh(first.body.refresh_token ?? "");
		expect(reuse.status).toBe(400);
		expect(reuse.body.error).toBe("invalid_grant");
		const anon = s.anon();
		expect(
			(await anon.get("/workspaces", bearer(next.body.access_token))).status,
		).toBe(401);
		expect((await s.refresh(next.body.refresh_token ?? "")).body.error).toBe(
			"invalid_grant",
		);
		const list = await s.ana.get<TokenDTO[]>(`/workspaces/${s.ws.id}/tokens`);
		expect(list.body[0]?.revokedAt).not.toBeNull();
	});

	it("a retry of the previous refresh token within 30 s answers 200 and keeps the authorization (final wave I5)", async () => {
		const s = await boot();
		const first = await s.exchange((await s.getCode(s.ana)).code);
		const lost = await s.refresh(first.body.refresh_token ?? "");
		expect(lost.status).toBe(200);
		s.t.ctx.advance(5_000);
		const retry = await s.refresh(first.body.refresh_token ?? "");
		expect(retry.status).toBe(200);
		const anon = s.anon();
		expect(
			(await anon.get("/workspaces", bearer(retry.body.access_token))).status,
		).toBe(200);
		const list = await s.ana.get<TokenDTO[]>(`/workspaces/${s.ws.id}/tokens`);
		expect(list.body[0]?.revokedAt).toBeNull();
	});

	it("errors in RFC form: unknown client, garbage, widening scope", async () => {
		const s = await boot();
		const first = await s.exchange(
			(await s.getCode(s.ana, { scope: "read" })).code,
		);
		expect((await s.refresh("ocicat_ort_aaaaaaaa_x", {})).body.error).toBe(
			"invalid_grant",
		);
		expect(
			(await s.refresh(first.body.refresh_token ?? "", { client_id: "nope" }))
				.status,
		).toBe(401);
		const widen = await s.refresh(first.body.refresh_token ?? "", {
			scope: "write",
		});
		expect(widen.status).toBe(400);
		expect(widen.body.error).toBe("invalid_scope");
	});

	it("the person revoking the token from the list kills the authorization (and its refresh)", async () => {
		const s = await boot();
		const first = await s.exchange((await s.getCode(s.ana)).code);
		const list = await s.ana.get<TokenDTO[]>(`/workspaces/${s.ws.id}/tokens`);
		expect((await s.ana.delete(`/tokens/${list.body[0]?.id}`)).status).toBe(
			204,
		);
		expect(
			(await s.anon().get("/workspaces", bearer(first.body.access_token)))
				.status,
		).toBe(401);
		expect((await s.refresh(first.body.refresh_token ?? "")).body.error).toBe(
			"invalid_grant",
		);
	});
});

describe("POST /oauth/revoke", () => {
	it("revokes by access or refresh token and always answers 200", async () => {
		const s = await boot();
		const a = await s.exchange((await s.getCode(s.ana)).code);
		const anon = s.anon();
		const res = await anon.post(
			"/oauth/revoke",
			form({ token: a.body.access_token }),
			FORM,
		);
		expect(res.status).toBe(200);
		expect(res.res.headers.get("access-control-allow-origin")).toBe("*");
		expect(
			(await anon.get("/workspaces", bearer(a.body.access_token))).status,
		).toBe(401);
		expect((await s.refresh(a.body.refresh_token ?? "")).body.error).toBe(
			"invalid_grant",
		);

		const b = await s.exchange((await s.getCode(s.ana)).code);
		const viaRefresh = await anon.post(
			"/oauth/revoke",
			form({
				token: b.body.refresh_token ?? "",
				token_type_hint: "refresh_token",
			}),
			FORM,
		);
		expect(viaRefresh.status).toBe(200);
		expect(
			(await anon.get("/workspaces", bearer(b.body.access_token))).status,
		).toBe(401);

		for (const token of [
			"garbage",
			"ocicat_oat_aaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		])
			expect(
				(await anon.post("/oauth/revoke", form({ token }), FORM)).status,
			).toBe(200);
		expect((await anon.post("/oauth/revoke", form({}), FORM)).status).toBe(400);
	});

	it("never touches a personal token", async () => {
		const s = await boot();
		const pat = await mintToken(s.ana, s.ws.id);
		const res = await s
			.anon()
			.post("/oauth/revoke", form({ token: pat.token }), FORM);
		expect(res.status).toBe(200);
		expect((await s.anon().get("/workspaces", bearer(pat.token))).status).toBe(
			200,
		);
	});
});

describe("round 1 fixes", () => {
	it("M5: the refresh grant validates resource like the code grant", async () => {
		const s = await boot();
		const first = await s.exchange((await s.getCode(s.ana)).code);
		const bad = await s.refresh(first.body.refresh_token ?? "", {
			resource: "https://other.example/mcp",
		});
		expect(bad.status).toBe(400);
		expect(bad.body.error).toBe("invalid_target");
		const ok = await s.refresh(first.body.refresh_token ?? "", {
			resource: "https://ocicat.test/mcp",
		});
		expect(ok.status).toBe(200);
	});

	it("M6: authorize accepts a loopback redirect_uri on another port", async () => {
		const s = await boot();
		const id = await register(
			s.t,
			{ redirect_uris: ["http://127.0.0.1:8123/cb"] },
			"198.51.100.61",
		);
		const res = await s.ana.get(
			authorizeQuery(id, s.pair.challenge, {
				redirect_uri: "http://127.0.0.1:40000/cb",
			}),
		);
		expect(res.res.headers.get("location")).toMatch(/^\/oauth\/consent\?/);
	});
});

describe("purges", () => {
	it("maintenance removes old codes, expired refresh tokens and unused clients", async () => {
		const s = await boot();
		const a = await s.exchange((await s.getCode(s.ana)).code);
		expect(a.status).toBe(200);
		await register(s.t, { client_name: "Olvidado" }, "198.51.100.60");
		s.t.ctx.advance(31 * 24 * 60 * 60_000);
		const line = await runMaintenance(s.t.ctx);
		expect(line).toContain("OAuth");
		const anon = s.anon();
		expect((await s.refresh(a.body.refresh_token ?? "")).status).toBe(401);
		expect(
			(await anon.get("/workspaces", bearer(a.body.access_token))).status,
		).toBe(401);
		const reg = await anon.post<OAuthErr>(
			"/oauth/token",
			form({
				grant_type: "authorization_code",
				code: "x",
				code_verifier: s.pair.verifier,
				redirect_uri: REDIRECT,
				client_id: s.clientId,
			}),
			FORM,
		);
		expect(reg.status).toBe(401);
	});
});
