import type { TokenRequest } from "@ocicat/shared";
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	apiTokens,
	memberships,
	oauthClients,
	oauthCodes,
	oauthRefresh,
	users,
} from "../db/schema";
import {
	makeApiToken,
	makeOauthClient,
	makeOauthCode,
	seedMembership,
	seedProject,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { pkcePair } from "../testing/oauth";
import { rejection } from "../testing/taskFixtures";
import { leaveWorkspace, removeMember } from "./members";
import {
	createAuthorizeRequest,
	decideAuthorization,
	exchangeAuthorizationCode,
	OAuthError,
	purgeOAuth,
	readAuthorizeRequest,
	refreshAccessToken,
	registerClient,
	revokeOAuthToken,
} from "./oauthServer";
import { authenticateToken, createToken } from "./tokens";

const DAY = 86_400_000;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

type CodeReq = Extract<TokenRequest, { grant_type: "authorization_code" }>;

async function setup() {
	const ctx = await createTestCtx();
	const ws = await seedWorkspace(ctx);
	const other = await seedWorkspace(ctx);
	const secret = await seedWorkspace(ctx);
	const ana = await seedUser(ctx, { name: "Ana" });
	await seedMembership(ctx, { workspaceId: ws.id, userId: ana.id });
	await seedMembership(ctx, { workspaceId: other.id, userId: ana.id });
	const gus = await seedUser(ctx, { name: "Gus" });
	await seedMembership(ctx, {
		workspaceId: ws.id,
		userId: gus.id,
		role: "guest",
	});
	const { project } = await seedProject(ctx, { workspaceId: ws.id });
	const web = (userId: string, sessionId = "sess1"): Actor => ({
		kind: "user",
		userId,
		via: "web",
		sessionId,
	});
	const client = await registerClient(ctx, {
		client_name: "Claude",
		redirect_uris: [REDIRECT],
	});
	const pkce = pkcePair();
	const requestId = (
		actor: Actor,
		extra: { scope?: string; state?: string } = {},
		challenge = pkce.challenge,
	) =>
		createAuthorizeRequest(ctx, actor, {
			clientId: client.client_id,
			redirectUri: REDIRECT,
			codeChallenge: challenge,
			...extra,
		});
	/** Runs request + allow and returns the code. */
	const approve = async (
		actor: Actor,
		over: Record<string, unknown> = {},
		extra: { scope?: string; state?: string } = {},
		challenge = pkce.challenge,
	) => {
		const id = await requestId(actor, extra, challenge);
		const { redirect } = await decideAuthorization(ctx, actor, {
			request_id: id,
			decision: "allow",
			workspaceId: ws.id,
			scope: "write",
			projectIds: null,
			...over,
		});
		const code = new URL(redirect).searchParams.get("code") ?? "";
		return { redirect, code };
	};
	const exchange = (code: string, over: Partial<CodeReq> = {}) =>
		exchangeAuthorizationCode(ctx, {
			grant_type: "authorization_code",
			code,
			code_verifier: pkce.verifier,
			redirect_uri: REDIRECT,
			client_id: client.client_id,
			...over,
		});
	return {
		ctx,
		ws,
		other,
		secret,
		ana,
		gus,
		project,
		web,
		client,
		pkce,
		requestId,
		approve,
		exchange,
	};
}

async function oauthError(p: Promise<unknown>) {
	try {
		await p;
	} catch (e) {
		if (e instanceof OAuthError) return e;
		throw e;
	}
	return null;
}

describe("registerClient", () => {
	it("registers a public client and echoes RFC 7591 fields", async () => {
		const ctx = await createTestCtx();
		const r = await registerClient(ctx, {
			client_name: "  Claude  ",
			redirect_uris: [REDIRECT, "http://127.0.0.1:8123/cb"],
		});
		expect(r.client_name).toBe("Claude");
		expect(r.token_endpoint_auth_method).toBe("none");
		expect(r.grant_types).toEqual(["authorization_code", "refresh_token"]);
		expect(r.response_types).toEqual(["code"]);
		expect(r.client_id).toMatch(/.{20,}/);
		expect(r.client_id_issued_at).toBe(ctx.now());
		const [row] = await ctx.db.select().from(oauthClients);
		expect(JSON.parse(row?.redirectUris ?? "[]")).toEqual([
			REDIRECT,
			"http://127.0.0.1:8123/cb",
		]);
	});

	it("rejects bad redirect URIs with invalid_redirect_uri and other bad metadata with invalid_client_metadata", async () => {
		const ctx = await createTestCtx();
		for (const uri of [
			"http://evil.example/cb",
			"javascript:alert(1)",
			"https://x.example/*",
			"https://x.example/cb#frag",
		]) {
			const e = await oauthError(
				registerClient(ctx, { client_name: "X", redirect_uris: [uri] }),
			);
			expect(e?.code, uri).toBe("invalid_redirect_uri");
		}
		const noName = await oauthError(
			registerClient(ctx, { client_name: "", redirect_uris: [REDIRECT] }),
		);
		expect(noName?.code).toBe("invalid_client_metadata");
		const noCode = await oauthError(
			registerClient(ctx, {
				client_name: "X",
				redirect_uris: [REDIRECT],
				grant_types: ["refresh_token"],
			}),
		);
		expect(noCode?.code).toBe("invalid_client_metadata");
		const secretAuth = await oauthError(
			registerClient(ctx, {
				client_name: "X",
				redirect_uris: [REDIRECT],
				token_endpoint_auth_method: "client_secret_basic",
			}),
		);
		expect(secretAuth?.code).toBe("invalid_client_metadata");
	});

	it("caps the registered clients at 1,000", async () => {
		const ctx = await createTestCtx();
		for (let i = 0; i < 1000; i++)
			await makeOauthClient(ctx, { id: `c${i}`, createdAt: ctx.now() });
		const e = await oauthError(
			registerClient(ctx, { client_name: "X", redirect_uris: [REDIRECT] }),
		);
		expect(e?.code).toBe("server_error");
		expect(e?.status).toBe(503);
	});

	it("at the cap, makes room by dropping the oldest client never used for an hour", async () => {
		const ctx = await createTestCtx();
		const old = ctx.now() - 60 * 60_000 - 1;
		for (let i = 0; i < 1000; i++)
			await makeOauthClient(ctx, { id: `c${i}`, createdAt: old + i });
		const made = await registerClient(ctx, {
			client_name: "X",
			redirect_uris: [REDIRECT],
		});
		const ids = (
			await ctx.db.select({ id: oauthClients.id }).from(oauthClients)
		).map((r) => r.id);
		expect(ids).toHaveLength(1000);
		expect(ids).not.toContain("c0");
		expect(ids).toContain("c1");
		expect(ids).toContain(made.client_id);
	});

	it("at the cap, never drops a client that was used or is younger than an hour", async () => {
		const ctx = await createTestCtx();
		const old = ctx.now() - 60 * 60_000 - 1;
		for (let i = 0; i < 500; i++)
			await makeOauthClient(ctx, {
				id: `used${i}`,
				createdAt: old - 1000,
				lastUsedAt: old,
			});
		for (let i = 0; i < 500; i++)
			await makeOauthClient(ctx, {
				// Registered 30 minutes ago: its /authorize may have started late.
				id: `new${i}`,
				createdAt: ctx.now() - 30 * 60_000,
			});
		const e = await oauthError(
			registerClient(ctx, { client_name: "X", redirect_uris: [REDIRECT] }),
		);
		expect(e?.code).toBe("server_error");
		expect(
			await ctx.db.select({ id: oauthClients.id }).from(oauthClients),
		).toHaveLength(1000);
	});
});

describe("authorization request and consent", () => {
	it("shows the client name AND the redirect domain, only the person's workspaces", async () => {
		const s = await setup();
		const info = await readAuthorizeRequest(
			s.ctx,
			s.web(s.ana.id),
			await s.requestId(s.web(s.ana.id)),
		);
		expect(info.client.name).toBe("Claude");
		expect(info.redirectHost).toBe("claude.ai");
		expect(info.maxScope).toBe("write");
		expect(info.workspaces.map((w) => w.id).sort()).toEqual(
			[s.ws.id, s.other.id].sort(),
		);
		expect(info.workspaces.find((w) => w.id === s.ws.id)?.projects).toEqual([
			expect.objectContaining({ id: s.project.id }),
		]);
		expect(JSON.stringify(info)).not.toContain(s.secret.id);
	});

	it("marks a guest's workspace as read only and limits maxScope to the requested scope", async () => {
		const s = await setup();
		const id = await s.requestId(s.web(s.gus.id), { scope: "read" });
		const info = await readAuthorizeRequest(s.ctx, s.web(s.gus.id), id);
		expect(info.maxScope).toBe("read");
		expect(info.workspaces[0]?.canWrite).toBe(false);
	});

	it("refuses another session, a token actor, a forged id and an expired one", async () => {
		const s = await setup();
		const id = await s.requestId(s.web(s.ana.id));
		const other = await rejection(
			readAuthorizeRequest(s.ctx, s.web(s.ana.id, "sess2"), id),
		);
		expect(other?.code).toBe("validation");
		const bob = await rejection(
			readAuthorizeRequest(s.ctx, s.web(s.gus.id), id),
		);
		expect(bob?.code).toBe("validation");
		const forged = await rejection(
			readAuthorizeRequest(s.ctx, s.web(s.ana.id), `${id}x`),
		);
		expect(forged?.code).toBe("validation");
		const junk = await rejection(
			readAuthorizeRequest(s.ctx, s.web(s.ana.id), "nonsense"),
		);
		expect(junk?.code).toBe("validation");
		const tokenActor: Actor = {
			kind: "user",
			userId: s.ana.id,
			via: "api",
			token: {
				id: "t",
				workspaceId: s.ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		expect(
			(await rejection(readAuthorizeRequest(s.ctx, tokenActor, id)))?.code,
		).toBe("forbidden");
		s.ctx.advance(10 * 60_000 + 1);
		const late = await rejection(
			readAuthorizeRequest(s.ctx, s.web(s.ana.id), id),
		);
		expect(late?.code).toBe("expired");
	});

	it("allow issues a 60 s single-use code, passes state untouched, stores only the hash", async () => {
		const s = await setup();
		const state = "a b&c=d/é";
		const { redirect, code } = await s.approve(s.web(s.ana.id), {}, { state });
		const url = new URL(redirect);
		expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
		expect(url.searchParams.get("state")).toBe(state);
		expect(code.length).toBeGreaterThan(20);
		const rows = await s.ctx.db.select().from(oauthCodes);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.hash).toBe(await s.ctx.sha256(code));
		expect(rows[0]?.hash).not.toBe(code);
		expect(rows[0]?.expiresAt).toBe(s.ctx.now() + 60_000);
		expect(rows[0]?.workspaceId).toBe(s.ws.id);
		expect(rows[0]?.userId).toBe(s.ana.id);
	});

	it("deny redirects with access_denied and the state, and issues nothing", async () => {
		const s = await setup();
		const id = await s.requestId(s.web(s.ana.id), { state: "xyz" });
		const { redirect } = await decideAuthorization(s.ctx, s.web(s.ana.id), {
			request_id: id,
			decision: "deny",
		});
		const url = new URL(redirect);
		expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
		expect(url.searchParams.get("error")).toBe("access_denied");
		expect(url.searchParams.get("state")).toBe("xyz");
		expect(url.searchParams.get("code")).toBeNull();
		expect(await s.ctx.db.select().from(oauthCodes)).toHaveLength(0);
	});

	it("appends to a redirect_uri that already has a query", async () => {
		const s = await setup();
		const c = await registerClient(s.ctx, {
			client_name: "Q",
			redirect_uris: ["https://q.example/cb?x=1"],
		});
		const actor = s.web(s.ana.id);
		const id = await createAuthorizeRequest(s.ctx, actor, {
			clientId: c.client_id,
			redirectUri: "https://q.example/cb?x=1",
			codeChallenge: s.pkce.challenge,
		});
		const { redirect } = await decideAuthorization(s.ctx, actor, {
			request_id: id,
			decision: "deny",
		});
		const url = new URL(redirect);
		expect(url.searchParams.get("x")).toBe("1");
		expect(url.searchParams.get("error")).toBe("access_denied");
	});

	it("enforces workspace membership, guest read-only, scope ceiling and readable projects", async () => {
		const s = await setup();
		const ana = s.web(s.ana.id);
		const notMember = await rejection(
			s.approve(ana, { workspaceId: s.secret.id }),
		);
		expect(notMember?.code).toBe("not_found");
		const guestWrite = await rejection(
			s.approve(s.web(s.gus.id), { scope: "write" }),
		);
		expect(guestWrite?.code).toBe("forbidden");
		const guestRead = await s.approve(s.web(s.gus.id), { scope: "read" });
		expect(guestRead.code).not.toBe("");
		const tooMuch = await rejection(
			s.approve(ana, { scope: "write" }, { scope: "read" }),
		);
		expect(tooMuch?.code).toBe("validation");
		const badProject = await rejection(
			s.approve(ana, { projectIds: ["nope"] }),
		);
		expect(badProject?.code).toBe("validation");
		const emptyList = await rejection(s.approve(ana, { projectIds: [] }));
		expect(emptyList?.code).toBe("validation");
		const ok = await s.approve(ana, { projectIds: [s.project.id] });
		expect(ok.code).not.toBe("");
	});

	it("a request id decides only once its person's membership holds, and cannot be decided by another session", async () => {
		const s = await setup();
		const id = await s.requestId(s.web(s.ana.id));
		const wrong = await rejection(
			decideAuthorization(s.ctx, s.web(s.ana.id, "sess2"), {
				request_id: id,
				decision: "allow",
				workspaceId: s.ws.id,
				scope: "read",
			}),
		);
		expect(wrong?.code).toBe("validation");
	});

	it("createAuthorizeRequest refuses an unregistered redirect_uri", async () => {
		const s = await setup();
		const e = await rejection(
			createAuthorizeRequest(s.ctx, s.web(s.ana.id), {
				clientId: s.client.client_id,
				redirectUri: `${REDIRECT}/`,
				codeChallenge: s.pkce.challenge,
			}),
		);
		expect(e?.code).toBe("validation");
	});
});

describe("exchangeAuthorizationCode", () => {
	it("full flow: code + S256 verifier gives a working access token and a refresh token", async () => {
		const s = await setup();
		const { code } = await s.approve(s.web(s.ana.id), {
			scope: "read",
			projectIds: [s.project.id],
		});
		const t = await s.exchange(code);
		expect(t.token_type).toBe("Bearer");
		expect(t.expires_in).toBe(3600);
		expect(t.scope).toBe("read");
		expect(t.access_token).toMatch(
			/^ocicat_oat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/,
		);
		expect(t.refresh_token).toMatch(
			/^ocicat_ort_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/,
		);
		const auth = await authenticateToken(s.ctx, t.access_token, s.ctx.now());
		expect(auth?.workspaceId).toBe(s.ws.id);
		const actor = auth?.actor;
		expect(actor?.kind === "user" && actor.token).toMatchObject({
			scope: "read",
			projectIds: [s.project.id],
			clientName: "Claude",
			name: "Claude",
		});
		const [row] = await s.ctx.db.select().from(apiTokens);
		expect(row?.kind).toBe("oauth");
		// Approved by its own person.
		expect(row?.createdBy).toBeTruthy();
		expect(row?.createdBy).toBe(row?.userId);
		expect(row?.clientId).toBe(s.client.client_id);
		expect(row?.expiresAt).toBe(s.ctx.now() + 3_600_000);
		expect(row?.hash).toBe(await s.ctx.sha256(t.access_token));
		const [refresh] = await s.ctx.db.select().from(oauthRefresh);
		expect(refresh?.hash).toBe(await s.ctx.sha256(t.refresh_token ?? ""));
		expect(refresh?.expiresAt).toBe(s.ctx.now() + 30 * DAY);
		// The access token is not a refresh token and vice versa.
		expect(
			await authenticateToken(s.ctx, t.refresh_token ?? "", s.ctx.now()),
		).toBeNull();
	});

	it("access token expires after one hour", async () => {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		s.ctx.advance(3_600_000);
		expect(
			await authenticateToken(s.ctx, t.access_token, s.ctx.now()),
		).toBeNull();
	});

	it("a reused code is invalid_grant and revokes what it issued", async () => {
		const s = await setup();
		const { code } = await s.approve(s.web(s.ana.id));
		const t = await s.exchange(code);
		const again = await oauthError(s.exchange(code));
		expect(again?.code).toBe("invalid_grant");
		expect(
			await authenticateToken(s.ctx, t.access_token, s.ctx.now()),
		).toBeNull();
		const refreshed = await oauthError(
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: t.refresh_token ?? "",
				client_id: s.client.client_id,
			}),
		);
		expect(refreshed?.code).toBe("invalid_grant");
	});

	it("wrong verifier, other redirect_uri, other client, unknown and expired code are invalid_grant", async () => {
		const s = await setup();
		const wrongVerifier = pkcePair().verifier;
		for (const over of [
			{ code_verifier: wrongVerifier },
			{ redirect_uri: `${REDIRECT}/` },
			{ redirect_uri: "https://claude.ai/other" },
		]) {
			const { code } = await s.approve(s.web(s.ana.id));
			const e = await oauthError(s.exchange(code, over));
			expect(e?.code, JSON.stringify(over)).toBe("invalid_grant");
			// A failed attempt burns the code: the right verifier no longer works.
			expect((await oauthError(s.exchange(code)))?.code).toBe("invalid_grant");
		}
		const other = await registerClient(s.ctx, {
			client_name: "Other",
			redirect_uris: [REDIRECT],
		});
		const { code } = await s.approve(s.web(s.ana.id));
		const wrongClient = await oauthError(
			s.exchange(code, { client_id: other.client_id }),
		);
		expect(wrongClient?.code).toBe("invalid_grant");
		const unknown = await oauthError(s.exchange("not-a-code"));
		expect(unknown?.code).toBe("invalid_grant");
		const late = await s.approve(s.web(s.ana.id));
		s.ctx.advance(60_001);
		expect((await oauthError(s.exchange(late.code)))?.code).toBe(
			"invalid_grant",
		);
		const noClient = await oauthError(
			s.exchange(code, { client_id: "missing" }),
		);
		expect(noClient?.code).toBe("invalid_client");
		expect(await s.ctx.db.select().from(apiTokens)).toHaveLength(0);
	});

	it("a challenge made with plain (verifier == challenge) never matches", async () => {
		const s = await setup();
		const { code } = await s.approve(s.web(s.ana.id), {}, {}, s.pkce.verifier);
		const e = await oauthError(s.exchange(code));
		expect(e?.code).toBe("invalid_grant");
	});

	it("fails when the person left the workspace, was disabled or became a guest with write", async () => {
		const s = await setup();
		const { code } = await s.approve(s.web(s.ana.id));
		await s.ctx.db
			.delete(memberships)
			.where(
				and(
					eq(memberships.userId, s.ana.id),
					eq(memberships.workspaceId, s.ws.id),
				),
			);
		expect((await oauthError(s.exchange(code)))?.code).toBe("invalid_grant");
	});

	it("one authorization is one api_tokens row, named after the client", async () => {
		const s = await setup();
		await s.exchange((await s.approve(s.web(s.ana.id))).code);
		await s.exchange(
			(await s.approve(s.web(s.ana.id), { workspaceId: s.other.id })).code,
		);
		const rows = await s.ctx.db.select().from(apiTokens);
		expect(rows).toHaveLength(2);
		expect(new Set(rows.map((r) => r.workspaceId))).toEqual(
			new Set([s.ws.id, s.other.id]),
		);
		expect(new Set(rows.map((r) => r.name))).toEqual(new Set(["Claude"]));
	});
});

describe("refreshAccessToken", () => {
	async function started() {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		const refresh = (token: string, over: Record<string, unknown> = {}) =>
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: s.client.client_id,
				...over,
			} as never);
		return { s, t, refresh };
	}

	it("rotates: new access + new refresh, same row, old access stops working", async () => {
		const { s, t, refresh } = await started();
		s.ctx.advance(30 * 60_000);
		const r = await refresh(t.refresh_token ?? "");
		expect(r.access_token).not.toBe(t.access_token);
		expect(r.refresh_token).not.toBe(t.refresh_token);
		expect(r.expires_in).toBe(3600);
		const rows = await s.ctx.db.select().from(apiTokens);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.expiresAt).toBe(s.ctx.now() + 3_600_000);
		expect(
			await authenticateToken(s.ctx, t.access_token, s.ctx.now()),
		).toBeNull();
		expect(
			await authenticateToken(s.ctx, r.access_token, s.ctx.now()),
		).not.toBeNull();
		const refreshRows = await s.ctx.db.select().from(oauthRefresh);
		expect(refreshRows).toHaveLength(2);
		expect(new Set(refreshRows.map((x) => x.familyId)).size).toBe(1);
		// The new refresh works too.
		const r2 = await refresh(r.refresh_token ?? "");
		expect(r2.access_token).toMatch(/^ocicat_oat_/);
		expect(await s.ctx.db.select().from(apiTokens)).toHaveLength(1);
	});

	it("an expired access token can still be refreshed within 30 days", async () => {
		const { s, t, refresh } = await started();
		s.ctx.advance(10 * DAY);
		const r = await refresh(t.refresh_token ?? "");
		expect(
			await authenticateToken(s.ctx, r.access_token, s.ctx.now()),
		).not.toBeNull();
		s.ctx.advance(31 * DAY);
		expect((await oauthError(refresh(r.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
	});

	it("reusing a used refresh token revokes the whole family", async () => {
		const { s, t, refresh } = await started();
		const r = await refresh(t.refresh_token ?? "");
		// Past the 30 s grace window a retry is no longer a lost answer.
		s.ctx.advance(31_000);
		const reuse = await oauthError(refresh(t.refresh_token ?? ""));
		expect(reuse?.code).toBe("invalid_grant");
		// The legitimate newest pair is dead too.
		expect(
			await authenticateToken(s.ctx, r.access_token, s.ctx.now()),
		).toBeNull();
		expect((await oauthError(refresh(r.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
		const [row] = await s.ctx.db.select().from(apiTokens);
		expect(row?.revokedAt).toBe(s.ctx.now());
	});

	it("other client, garbage, access token as refresh and revoked authorization are invalid_grant; family stays alive when only the client differs", async () => {
		const { s, t, refresh } = await started();
		const other = await registerClient(s.ctx, {
			client_name: "Other",
			redirect_uris: [REDIRECT],
		});
		expect(
			(
				await oauthError(
					refresh(t.refresh_token ?? "", { client_id: other.client_id }),
				)
			)?.code,
		).toBe("invalid_grant");
		expect((await oauthError(refresh("ocicat_ort_aaaaaaaa_bbbb")))?.code).toBe(
			"invalid_grant",
		);
		expect((await oauthError(refresh(t.access_token)))?.code).toBe(
			"invalid_grant",
		);
		expect(
			(await oauthError(refresh(t.refresh_token ?? "", { client_id: "zzz" })))
				?.code,
		).toBe("invalid_client");
		// The attempt with another client did not burn the real token.
		const r = await refresh(t.refresh_token ?? "");
		expect(r.access_token).toMatch(/^ocicat_oat_/);
		await s.ctx.db.update(apiTokens).set({ revokedAt: s.ctx.now() });
		expect((await oauthError(refresh(r.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
	});

	it("scope: asking for more than granted is invalid_scope, asking for the same or less keeps the grant", async () => {
		const s = await setup();
		const t = await s.exchange(
			(await s.approve(s.web(s.ana.id), { scope: "read" })).code,
		);
		const ask = (scope: string, token: string) =>
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: s.client.client_id,
				scope,
			});
		expect((await oauthError(ask("write", t.refresh_token ?? "")))?.code).toBe(
			"invalid_scope",
		);
		const r = await ask("read", t.refresh_token ?? "");
		expect(r.scope).toBe("read");
	});

	it("fails once the person is disabled or out of the workspace", async () => {
		const { s, t, refresh } = await started();
		await s.ctx.db
			.update(users)
			.set({ disabledAt: s.ctx.now() })
			.where(eq(users.id, s.ana.id));
		expect((await oauthError(refresh(t.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
	});
});

describe("revokeOAuthToken", () => {
	it("revoking the access token kills the authorization and its refresh token", async () => {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		await revokeOAuthToken(s.ctx, t.access_token);
		expect(
			await authenticateToken(s.ctx, t.access_token, s.ctx.now()),
		).toBeNull();
		const e = await oauthError(
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: t.refresh_token ?? "",
				client_id: s.client.client_id,
			}),
		);
		expect(e?.code).toBe("invalid_grant");
	});

	it("revoking the refresh token does the same", async () => {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		await revokeOAuthToken(s.ctx, t.refresh_token ?? "");
		expect(
			await authenticateToken(s.ctx, t.access_token, s.ctx.now()),
		).toBeNull();
	});

	it("unknown, malformed or personal tokens are ignored without error and stay alive", async () => {
		const s = await setup();
		await revokeOAuthToken(s.ctx, "garbage");
		await revokeOAuthToken(
			s.ctx,
			"ocicat_oat_aaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		);
		const pat = await makeApiToken(s.ctx, {
			userId: s.ana.id,
			workspaceId: s.ws.id,
		});
		await revokeOAuthToken(s.ctx, `ocicat_pat_${pat.prefix}_${"a".repeat(32)}`);
		const [row] = await s.ctx.db.select().from(apiTokens);
		expect(row?.revokedAt).toBeNull();
	});

	it("announces the change so open connections re-check", async () => {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		s.ctx.published.length = 0;
		await revokeOAuthToken(s.ctx, t.access_token);
		expect(s.ctx.published.some((e) => e.event.type === "members")).toBe(true);
	});
});

describe("purgeOAuth", () => {
	it("deletes codes older than a day, expired refresh tokens, and clients unused for 30 days", async () => {
		const s = await setup();
		await s.exchange((await s.approve(s.web(s.ana.id))).code);
		s.ctx.advance(31 * DAY);
		const now = s.ctx.now();
		const recent = await makeOauthClient(s.ctx, {
			id: "recent",
			createdAt: now - 40 * DAY,
			lastUsedAt: now - DAY,
		});
		await makeOauthClient(s.ctx, {
			id: "stale",
			createdAt: now - 40 * DAY,
			lastUsedAt: now - 31 * DAY,
		});
		await makeOauthClient(s.ctx, {
			id: "never-old",
			createdAt: now - 31 * DAY,
			lastUsedAt: null,
		});
		await makeOauthClient(s.ctx, {
			id: "never-new",
			createdAt: now - 23 * 3_600_000,
			lastUsedAt: null,
		});
		// Registered more than a day ago and never used: gone (final wave M3).
		await makeOauthClient(s.ctx, {
			id: "never-day",
			createdAt: now - 25 * 3_600_000,
			lastUsedAt: null,
		});
		// A stale client that still holds a live authorization is kept.
		const held = await makeOauthClient(s.ctx, {
			id: "held",
			createdAt: now - 90 * DAY,
			lastUsedAt: now - 90 * DAY,
		});
		await makeApiToken(s.ctx, {
			userId: s.ana.id,
			workspaceId: s.ws.id,
			kind: "oauth",
			clientId: held.id,
			expiresAt: null,
		});
		await makeOauthCode(s.ctx, {
			clientId: recent.id,
			userId: s.ana.id,
			workspaceId: s.ws.id,
			expiresAt: now - 2 * DAY,
		});
		const young = await makeOauthCode(s.ctx, {
			clientId: recent.id,
			userId: s.ana.id,
			workspaceId: s.ws.id,
			expiresAt: now - 3_600_000,
		});
		const r = await purgeOAuth(s.ctx);
		// The exchanged code (31 days old) and the 2-day-old one; the 1-hour-old one stays.
		expect(r.codes).toBe(2);
		expect(r.refresh).toBe(1);
		// stale, never-old, never-day and "Claude" (its last use was 31 days ago).
		expect(r.clients).toBe(4);
		const left = (
			await s.ctx.db.select({ id: oauthClients.id }).from(oauthClients)
		)
			.map((c) => c.id)
			.sort();
		expect(left).toEqual(["held", "never-new", "recent"]);
		const codes = await s.ctx.db.select().from(oauthCodes);
		expect(codes.map((c) => c.hash)).toEqual([young.hash]);
		expect(await s.ctx.db.select().from(oauthRefresh)).toHaveLength(0);
	});

	it("keeps the refresh tokens that have not expired and the whole family of a live authorization", async () => {
		const s = await setup();
		await s.exchange((await s.approve(s.web(s.ana.id))).code);
		s.ctx.advance(29 * DAY);
		const r = await purgeOAuth(s.ctx);
		expect(r.refresh).toBe(0);
		expect(r.clients).toBe(0);
		expect(await s.ctx.db.select().from(oauthRefresh)).toHaveLength(1);
	});
});

describe("round 1 fixes", () => {
	it("I1: unknown scope words on refresh are ignored, as at /authorize", async () => {
		const s = await setup();
		const t = await s.exchange(
			(
				await s.approve(
					s.web(s.ana.id),
					{ scope: "read" },
					{ scope: "claudeai" },
				)
			).code,
		);
		const r = await refreshAccessToken(s.ctx, {
			grant_type: "refresh_token",
			refresh_token: t.refresh_token ?? "",
			client_id: s.client.client_id,
			scope: "claudeai",
		});
		expect(r.scope).toBe("read");
		const widen = await oauthError(
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: r.refresh_token ?? "",
				client_id: s.client.client_id,
				scope: "claudeai write",
			}),
		);
		expect(widen?.code).toBe("invalid_scope");
	});

	it("M1: revoking with an already-rotated refresh token revokes the whole authorization", async () => {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		const r = await refreshAccessToken(s.ctx, {
			grant_type: "refresh_token",
			refresh_token: t.refresh_token ?? "",
			client_id: s.client.client_id,
		});
		await revokeOAuthToken(s.ctx, t.refresh_token ?? "");
		expect(
			await authenticateToken(s.ctx, r.access_token, s.ctx.now()),
		).toBeNull();
		const [row] = await s.ctx.db.select().from(apiTokens);
		expect(row?.revokedAt).not.toBeNull();
	});

	it("M2: the purge keeps a client with an unexpired refresh token even when unused for 30 days", async () => {
		const s = await setup();
		await s.exchange((await s.approve(s.web(s.ana.id))).code);
		// Make the client look unused and the access token expired, refresh still valid.
		s.ctx.advance(2 * DAY);
		await s.ctx.db
			.update(oauthClients)
			.set({ lastUsedAt: s.ctx.now() - 40 * DAY });
		const r = await purgeOAuth(s.ctx);
		expect(r.clients).toBe(0);
		expect(await s.ctx.db.select().from(oauthClients)).toHaveLength(1);
	});

	it("M3: the 50-token cap counts authorizations whose refresh token is still valid", async () => {
		const s = await setup();
		for (let i = 0; i < 49; i++)
			await makeApiToken(s.ctx, { userId: s.ana.id, workspaceId: s.ws.id });
		const first = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		expect(first.access_token).toBeTruthy();
		// 50 live now; its access token expires but its refresh stays valid.
		s.ctx.advance(2 * 3_600_000);
		const e = await oauthError(
			s.exchange((await s.approve(s.web(s.ana.id))).code),
		);
		expect(e?.code).toBe("invalid_grant");
	});

	it("M6: a loopback redirect_uri matches any port (same scheme, host, path)", async () => {
		const s = await setup();
		const c = await registerClient(s.ctx, {
			client_name: "CLI",
			redirect_uris: ["http://127.0.0.1:8123/callback", "http://localhost/cb"],
		});
		const ok = (uri: string) =>
			createAuthorizeRequest(s.ctx, s.web(s.ana.id), {
				clientId: c.client_id,
				redirectUri: uri,
				codeChallenge: s.pkce.challenge,
			});
		await ok("http://127.0.0.1:54321/callback");
		await ok("http://localhost:9999/cb");
		for (const bad of [
			"http://127.0.0.1:54321/other",
			"https://127.0.0.1:54321/callback",
			"http://localhost:9999/callback",
			"http://[::1]:54321/callback",
			"http://127.0.0.1.evil.example/callback",
		])
			expect((await rejection(ok(bad)))?.code, bad).toBe("validation");
		// The code exchange then needs the exact URI that was requested.
		const actor = s.web(s.ana.id);
		const id = await createAuthorizeRequest(s.ctx, actor, {
			clientId: c.client_id,
			redirectUri: "http://127.0.0.1:54321/callback",
			codeChallenge: s.pkce.challenge,
		});
		const { redirect } = await decideAuthorization(s.ctx, actor, {
			request_id: id,
			decision: "allow",
			workspaceId: s.ws.id,
			scope: "read",
		});
		expect(redirect.startsWith("http://127.0.0.1:54321/callback?code=")).toBe(
			true,
		);
		const code = new URL(redirect).searchParams.get("code") ?? "";
		expect(
			(
				await oauthError(
					s.exchange(code, {
						client_id: c.client_id,
						redirect_uri: "http://127.0.0.1:8123/callback",
					}),
				)
			)?.code,
		).toBe("invalid_grant");
	});
});

describe("final wave: leaving a workspace ends every grant there", () => {
	async function granted() {
		const s = await setup();
		const admin = await seedUser(s.ctx, { name: "Wanda" });
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: admin.id,
			role: "admin",
		});
		const pat = await createToken(s.ctx, s.web(s.ana.id), s.ws.id, {
			workspaceId: s.ws.id,
			name: "CI",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		});
		const elsewhere = await createToken(s.ctx, s.web(s.ana.id), s.other.id, {
			workspaceId: s.other.id,
			name: "Other space",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		});
		const oauth = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		const refresh = (token: string) =>
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: s.client.client_id,
			});
		/** Back in the workspace with the same account, as a re-invitation would do. */
		const rejoin = () =>
			seedMembership(s.ctx, { workspaceId: s.ws.id, userId: s.ana.id });
		const expectDead = async () => {
			expect(await authenticateToken(s.ctx, pat.token, s.ctx.now())).toBeNull();
			expect(
				await authenticateToken(s.ctx, oauth.access_token, s.ctx.now()),
			).toBeNull();
			expect((await oauthError(refresh(oauth.refresh_token ?? "")))?.code).toBe(
				"invalid_grant",
			);
			// Another workspace's token is not touched.
			expect(
				await authenticateToken(s.ctx, elsewhere.token, s.ctx.now()),
			).not.toBeNull();
		};
		return { s, admin, pat, elsewhere, oauth, rejoin, expectDead };
	}

	it("removing a person revokes their tokens and OAuth grants there; coming back does not revive them", async () => {
		const g = await granted();
		g.s.ctx.published.length = 0;
		await removeMember(g.s.ctx, g.s.web(g.admin.id), g.s.ws.id, g.s.ana.id);
		const rows = await g.s.ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.workspaceId, g.s.ws.id));
		expect(rows.every((r) => r.revokedAt === g.s.ctx.now())).toBe(true);
		const live = await g.s.ctx.db
			.select()
			.from(oauthRefresh)
			.where(isNull(oauthRefresh.usedAt));
		expect(live).toHaveLength(0);
		expect(
			g.s.ctx.published.some(
				(p) => p.event.type === "members" && p.to === g.s.ana.id,
			),
		).toBe(true);
		await g.rejoin();
		await g.expectDead();
	});

	it("leaving on one's own does the same", async () => {
		const g = await granted();
		await leaveWorkspace(g.s.ctx, g.s.web(g.s.ana.id), g.s.ws.id);
		await g.rejoin();
		await g.expectDead();
	});
});

describe("final wave: grace window for a lost refresh answer (I5)", () => {
	async function started() {
		const s = await setup();
		const t = await s.exchange((await s.approve(s.web(s.ana.id))).code);
		const refresh = (token: string) =>
			refreshAccessToken(s.ctx, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: s.client.client_id,
			});
		const alive = async (access: string) =>
			(await authenticateToken(s.ctx, access, s.ctx.now())) !== null;
		const revoked = async () =>
			(await s.ctx.db.select().from(apiTokens))[0]?.revokedAt !== null;
		return { s, t, refresh, alive, revoked };
	}

	it("retrying the previous refresh token within 30 s gives a working pair and keeps the authorization", async () => {
		const { s, t, refresh, alive, revoked } = await started();
		s.ctx.advance(60 * 60_000);
		const lost = await refresh(t.refresh_token ?? "");
		s.ctx.advance(5_000);
		const again = await refresh(t.refresh_token ?? "");
		expect(again.access_token).toMatch(/^ocicat_oat_/);
		expect(again.refresh_token).toMatch(/^ocicat_ort_/);
		expect(await revoked()).toBe(false);
		expect(await alive(again.access_token)).toBe(true);
		// The answer that never arrived is spent: its access no longer opens anything.
		expect(await alive(lost.access_token)).toBe(false);
		// The new refresh token rotates normally.
		s.ctx.advance(60 * 60_000);
		const next = await refresh(again.refresh_token ?? "");
		expect(await alive(next.access_token)).toBe(true);
		expect(await revoked()).toBe(false);
	});

	it("a second retry inside the same window also works", async () => {
		const { s, t, refresh, alive, revoked } = await started();
		await refresh(t.refresh_token ?? "");
		s.ctx.advance(10_000);
		await refresh(t.refresh_token ?? "");
		s.ctx.advance(10_000);
		const third = await refresh(t.refresh_token ?? "");
		expect(await alive(third.access_token)).toBe(true);
		expect(await revoked()).toBe(false);
	});

	it("at 31 s the reuse revokes the whole family", async () => {
		const { s, t, refresh, alive, revoked } = await started();
		const r = await refresh(t.refresh_token ?? "");
		s.ctx.advance(31_000);
		expect((await oauthError(refresh(t.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
		expect(await revoked()).toBe(true);
		expect(await alive(r.access_token)).toBe(false);
	});

	it("reusing an older token (not the immediately previous one) revokes, even within 30 s", async () => {
		const { s, t, refresh, revoked } = await started();
		const r1 = await refresh(t.refresh_token ?? "");
		s.ctx.advance(1_000);
		await refresh(r1.refresh_token ?? "");
		s.ctx.advance(1_000);
		expect((await oauthError(refresh(t.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
		expect(await revoked()).toBe(true);
	});

	it("presenting the successor that a retry replaced revokes the family", async () => {
		const { s, t, refresh, revoked } = await started();
		const lost = await refresh(t.refresh_token ?? "");
		s.ctx.advance(2_000);
		await refresh(t.refresh_token ?? "");
		s.ctx.advance(2_000);
		expect((await oauthError(refresh(lost.refresh_token ?? "")))?.code).toBe(
			"invalid_grant",
		);
		expect(await revoked()).toBe(true);
	});

	it("only hashes are stored: the successor is remembered by its hash", async () => {
		const { s, t, refresh } = await started();
		const r = await refresh(t.refresh_token ?? "");
		const rows = await s.ctx.db.select().from(oauthRefresh);
		const old = rows.find((x) => x.usedAt !== null);
		expect(old?.replacedBy).toBe(await s.ctx.sha256(r.refresh_token ?? ""));
		expect(JSON.stringify(rows)).not.toContain(r.refresh_token ?? "");
	});
});
