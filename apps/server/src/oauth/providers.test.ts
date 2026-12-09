import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	codeChallenge,
	createGitHubClient,
	createGoogleClient,
	generateCodeVerifier,
	generateState,
	identityFromGitHub,
	identityFromGoogleUserinfo,
	ProviderError,
	redirectUri,
} from "./providers";

type Call = { url: string; init: RequestInit };
type Reply = Response | Error | (() => Response | Promise<Response>);

function fakeFetch(replies: Reply[]) {
	const calls: Call[] = [];
	const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
		calls.push({ url: String(input), init });
		const next = replies.shift();
		if (!next) throw new Error("unexpected fetch");
		if (next instanceof Error) throw next;
		return typeof next === "function" ? next() : next;
	}) as typeof fetch;
	return { fn, calls };
}
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
const hdr = (c: Call | undefined, name: string) =>
	new Headers(c?.init.headers).get(name);
const form = (c: Call | undefined) =>
	Object.fromEntries(new URLSearchParams(String(c?.init.body)));

const URI = "https://ocicat.test/api/v1/auth/oauth/google/callback";
const CFG = { clientId: "cid", clientSecret: "csecret" };

describe("state and PKCE", () => {
	it("are 32 random bytes in base64url and the challenge is S256", () => {
		const a = generateState();
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(generateState()).not.toBe(a);
		expect(generateCodeVerifier()).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const v = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
		// RFC 7636 appendix B example
		expect(codeChallenge(v)).toBe(
			"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		);
		expect(codeChallenge(v)).toBe(
			createHash("sha256").update(v).digest("base64url"),
		);
	});
});

describe("Google client", () => {
	it("builds the authorization URL with PKCE and the three scopes", () => {
		const url = createGoogleClient(CFG, URI).createAuthorizationUrl(
			"st",
			"ver",
		);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			response_type: "code",
			client_id: "cid",
			redirect_uri: URI,
			scope: "openid email profile",
			state: "st",
			code_challenge: codeChallenge("ver"),
			code_challenge_method: "S256",
		});
	});

	it("exchanges the code, then reads the identity from userinfo", async () => {
		const { fn, calls } = fakeFetch([
			json({ access_token: "AT", id_token: "ignored", token_type: "Bearer" }),
			json({
				sub: "110169",
				email: "luz@example.com",
				email_verified: true,
				name: "Luz",
				picture: "https://lh3.googleusercontent.com/a/p",
			}),
		]);
		const id = await createGoogleClient(CFG, URI, fn).exchange("CODE", "ver");
		expect(id).toEqual({
			providerUserId: "110169",
			email: "luz@example.com",
			emailVerified: true,
			name: "Luz",
			avatarUrl: "https://lh3.googleusercontent.com/a/p",
		});
		expect(calls[0]?.url).toBe("https://oauth2.googleapis.com/token");
		expect(calls[0]?.init.method).toBe("POST");
		expect(hdr(calls[0], "content-type")).toBe(
			"application/x-www-form-urlencoded",
		);
		expect(form(calls[0])).toEqual({
			grant_type: "authorization_code",
			code: "CODE",
			code_verifier: "ver",
			client_id: "cid",
			client_secret: "csecret",
			redirect_uri: URI,
		});
		expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
		expect(calls[1]?.url).toBe(
			"https://openidconnect.googleapis.com/v1/userinfo",
		);
		expect(calls[1]?.init.method ?? "GET").toBe("GET");
		expect(hdr(calls[1], "authorization")).toBe("Bearer AT");
		expect(calls[1]?.init.signal).toBeInstanceOf(AbortSignal);
	});

	it.each([
		["a non-2xx token response", [json({ error: "invalid_grant" }, 400)]],
		[
			"malformed JSON from the token endpoint",
			[new Response("<html>", { status: 200 })],
		],
		["a token response without access_token", [json({ error: "x" })]],
		[
			"a non-2xx userinfo response",
			[json({ access_token: "AT" }), json({}, 401)],
		],
		[
			"userinfo without sub",
			[json({ access_token: "AT" }), json({ email: "a@b.co" })],
		],
		[
			"userinfo without email",
			[json({ access_token: "AT" }), json({ sub: "1" })],
		],
		["a network failure", [new TypeError("fetch failed")]],
		[
			"a timeout",
			[new DOMException("The operation timed out", "TimeoutError")],
		],
	] as [string, Reply[]][])(
		"fails with ProviderError on %s",
		async (_, replies) => {
			const { fn } = fakeFetch(replies);
			const err = await createGoogleClient(CFG, URI, fn)
				.exchange("c", "v")
				.then(
					() => null,
					(e: unknown) => e,
				);
			expect(err).toBeInstanceOf(ProviderError);
		},
	);

	it("never puts response bodies or secrets in the error", async () => {
		const { fn } = fakeFetch([json({ error: "SECRETBODY" }, 400)]);
		const err = (await createGoogleClient(CFG, URI, fn)
			.exchange("c", "v")
			.catch((e: unknown) => e)) as ProviderError;
		expect(err.message).not.toContain("SECRETBODY");
		expect(err.message).not.toContain("csecret");
		expect(err.status).toBe(400);
	});
});

describe("identityFromGoogleUserinfo", () => {
	const base = { sub: "1", email: "a@b.co", email_verified: true, name: "A" };
	it("treats anything but boolean true as unverified", () => {
		for (const v of [undefined, false, "true", 1, null])
			expect(
				identityFromGoogleUserinfo({ ...base, email_verified: v })
					.emailVerified,
			).toBe(false);
	});
	it("falls back to the email without a name and omits a missing picture", () => {
		const { name: _n, ...rest } = base;
		const id = identityFromGoogleUserinfo(rest);
		expect(id.name).toBe("a@b.co");
		expect(id).not.toHaveProperty("avatarUrl");
	});
	it("rejects a non-object", () => {
		expect(() => identityFromGoogleUserinfo("x")).toThrow(ProviderError);
	});
});

const GH_USER = {
	login: "octocat",
	id: 583231,
	avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4",
	name: "The Octocat",
	email: "public@example.com",
};
const GH_EMAILS = [
	{
		email: "octocat@github.com",
		verified: true,
		primary: true,
		visibility: "public",
	},
	{
		email: "other@example.com",
		verified: true,
		primary: false,
		visibility: null,
	},
];
const GH_URI = "https://ocicat.test/api/v1/auth/oauth/github/callback";

describe("GitHub client", () => {
	it("builds the authorization URL (state, no PKCE)", () => {
		const url = createGitHubClient(CFG, GH_URI).createAuthorizationUrl(
			"st",
			"ver",
		);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://github.com/login/oauth/authorize",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: "cid",
			redirect_uri: GH_URI,
			scope: "read:user user:email",
			state: "st",
		});
	});

	it("exchanges the code and reads /user and /user/emails", async () => {
		const { fn, calls } = fakeFetch([
			json({
				access_token: "GT",
				token_type: "bearer",
				scope: "read:user,user:email",
			}),
			json(GH_USER),
			json(GH_EMAILS),
		]);
		const id = await createGitHubClient(CFG, GH_URI, fn).exchange(
			"CODE",
			"ver",
		);
		expect(id).toEqual({
			providerUserId: "583231",
			email: "octocat@github.com",
			emailVerified: true,
			name: "The Octocat",
			avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
		});
		expect(calls[0]?.url).toBe("https://github.com/login/oauth/access_token");
		expect(calls[0]?.init.method).toBe("POST");
		expect(hdr(calls[0], "accept")).toBe("application/json");
		expect(form(calls[0])).toEqual({
			client_id: "cid",
			client_secret: "csecret",
			code: "CODE",
			redirect_uri: GH_URI,
		});
		const urls = calls
			.slice(1)
			.map((c) => c.url)
			.sort();
		expect(urls).toEqual([
			"https://api.github.com/user",
			"https://api.github.com/user/emails",
		]);
		for (const c of calls.slice(1)) {
			expect(hdr(c, "authorization")).toBe("Bearer GT");
			expect(hdr(c, "accept")).toBe("application/vnd.github+json");
			expect(hdr(c, "user-agent")).toBe("Ocicat");
			expect(c.init.signal).toBeInstanceOf(AbortSignal);
		}
	});

	it.each([
		[
			"a 200 with an error body (bad code)",
			[json({ error: "bad_verification_code" })],
		],
		["a non-2xx token response", [json({}, 500)]],
		["malformed JSON", [new Response("nope")]],
		[
			"a non-2xx /user",
			[json({ access_token: "GT" }), json({}, 403), json(GH_EMAILS)],
		],
		[
			"a user without id",
			[json({ access_token: "GT" }), json({ login: "x" }), json(GH_EMAILS)],
		],
		["a timeout", [new DOMException("timed out", "TimeoutError")]],
	] as [string, Reply[]][])(
		"fails with ProviderError on %s",
		async (_, replies) => {
			const { fn } = fakeFetch(replies);
			const err = await createGitHubClient(CFG, GH_URI, fn)
				.exchange("c", "v")
				.then(
					() => null,
					(e: unknown) => e,
				);
			expect(err).toBeInstanceOf(ProviderError);
		},
	);

	it("with no primary verified email reports it as unverified; with no primary at all it fails", async () => {
		const unverified = fakeFetch([
			json({ access_token: "GT" }),
			json(GH_USER),
			json([
				{
					email: "p@example.com",
					verified: false,
					primary: true,
					visibility: null,
				},
			]),
		]);
		const id = await createGitHubClient(CFG, GH_URI, unverified.fn).exchange(
			"c",
			"v",
		);
		expect(id).toMatchObject({ email: "p@example.com", emailVerified: false });

		const none = fakeFetch([
			json({ access_token: "GT" }),
			json(GH_USER),
			json([GH_EMAILS[1]]),
		]);
		await expect(
			createGitHubClient(CFG, GH_URI, none.fn).exchange("c", "v"),
		).rejects.toBeInstanceOf(ProviderError);
	});
});

describe("identityFromGitHub", () => {
	it("falls back to login when name is null and ignores the profile email", () => {
		const id = identityFromGitHub({ ...GH_USER, name: null }, GH_EMAILS);
		expect(id.name).toBe("octocat");
		expect(id.email).toBe("octocat@github.com");
	});
	it("throws on a non-numeric id or non-array emails", () => {
		expect(() =>
			identityFromGitHub({ ...GH_USER, id: "x" }, GH_EMAILS),
		).toThrow(ProviderError);
		expect(() => identityFromGitHub(GH_USER, "nope")).toThrow(ProviderError);
	});
});

describe("redirectUri", () => {
	it("is the callback under the public URL", () => {
		expect(redirectUri("https://ocicat.test", "github")).toBe(
			"https://ocicat.test/api/v1/auth/oauth/github/callback",
		);
	});
});
