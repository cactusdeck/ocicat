import { parseToken, tokensEqual } from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "../ctx";
import { apiTokens, memberships, projectMembers, users } from "../db/schema";
import { can } from "../policy";
import {
	makeApiToken,
	makeOauthClient,
	makeOauthRefresh,
	seedMembership,
	seedProject,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { countQueries } from "../testing/queryCount";
import { rejection } from "../testing/taskFixtures";
import { createTask } from "./tasks";
import {
	authenticateToken,
	createToken,
	currentTokenActor,
	listTokens,
	revokeToken,
	tokenStillValid,
	touchToken,
} from "./tokens";

vi.mock("@ocicat/shared", async (orig) => {
	const real = await orig<typeof import("@ocicat/shared")>();
	return { ...real, tokensEqual: vi.fn(real.tokensEqual) };
});

const DAY = 86_400_000;

async function setup() {
	const ctx = await createTestCtx();
	const ws = await seedWorkspace(ctx);
	const other = await seedWorkspace(ctx);
	const ana = await seedUser(ctx, { name: "Ana" });
	await seedMembership(ctx, {
		workspaceId: ws.id,
		userId: ana.id,
		role: "member",
	});
	await seedMembership(ctx, {
		workspaceId: other.id,
		userId: ana.id,
		role: "member",
	});
	const bob = await seedUser(ctx, { name: "Bob" });
	await seedMembership(ctx, {
		workspaceId: ws.id,
		userId: bob.id,
		role: "member",
	});
	const web = (userId: string): Actor => ({
		kind: "user",
		userId,
		via: "web",
		sessionId: "sess",
	});
	const pul = (await seedProject(ctx, { workspaceId: ws.id, key: "PUL" }))
		.project;
	const web2 = (await seedProject(ctx, { workspaceId: ws.id, key: "WEB" }))
		.project;
	const input = (over: Record<string, unknown> = {}) => ({
		workspaceId: ws.id,
		name: "Laptop",
		scope: "write" as const,
		projectIds: null,
		expiresInDays: null,
		...over,
	});
	const make = (over: Record<string, unknown> = {}, actor = web(ana.id)) =>
		createToken(
			ctx,
			actor,
			ws.id,
			input(over) as Parameters<typeof createToken>[3],
		);
	return { ctx, ws, other, ana, bob, web, pul, web2, input, make };
}

describe("createToken", () => {
	it("returns the secret once, in the documented format, and stores only its hash", async () => {
		const { ctx, ws, ana, make } = await setup();
		const made = await make({ name: "  Laptop of Ana " });
		const parsed = parseToken(made.token);
		expect(parsed).not.toBeNull();
		expect(parsed?.kind).toBe("pat");
		expect(made).toMatchObject({
			name: "Laptop of Ana",
			workspaceId: ws.id,
			scope: "write",
			projectIds: null,
			prefix: parsed?.prefix,
			kind: "pat",
			clientName: null,
			createdAt: ctx.now(),
			lastUsedAt: null,
			expiresAt: null,
			revokedAt: null,
		});
		const [row] = await ctx.db.select().from(apiTokens);
		expect(row?.userId).toBe(ana.id);
		expect(row?.createdBy).toBe(ana.id);
		expect(row?.hash).toBe(await ctx.sha256(made.token));
		expect(JSON.stringify(row)).not.toContain(parsed?.secret ?? "?");
		expect(ctx.warnings.join(" ")).not.toContain(parsed?.secret ?? "?");
	});

	it("never repeats a token nor a prefix", async () => {
		const { make } = await setup();
		const a = await make();
		const b = await make({ name: "Other" });
		expect(a.token).not.toBe(b.token);
		expect(a.prefix).not.toBe(b.prefix);
	});

	it("expiresInDays sets the instant; null never expires", async () => {
		const { make, ctx } = await setup();
		expect((await make({ expiresInDays: 30 })).expiresAt).toBe(
			ctx.now() + 30 * DAY,
		);
		expect((await make({ expiresInDays: null })).expiresAt).toBeNull();
	});

	it("keeps a project list (deduplicated) of readable projects of that workspace", async () => {
		const { make, pul } = await setup();
		const t = await make({ projectIds: [pul.id, pul.id] });
		expect(t.projectIds).toEqual([pul.id]);
	});

	it("rejects an empty list, an unknown project, one of another workspace and one the person cannot read", async () => {
		const { ctx, ws, other, make, web2 } = await setup();
		const foreign = (
			await seedProject(ctx, { workspaceId: other.id, key: "ZZZ" })
		).project;
		const closed = (
			await seedProject(ctx, {
				workspaceId: ws.id,
				key: "SEC",
				visibility: "restricted",
			})
		).project;
		for (const projectIds of [
			[],
			["nope"],
			[foreign.id],
			[web2.id, closed.id],
		]) {
			const e = await rejection(make({ projectIds }));
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("projectIds");
		}
	});

	it("a guest can read but not write", async () => {
		const { ctx, ws, make, web } = await setup();
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		expect((await make({ scope: "read" }, web(guest.id))).scope).toBe("read");
		expect(
			(await rejection(make({ scope: "write" }, web(guest.id))))?.code,
		).toBe("forbidden");
	});

	it("only a cookie session creates tokens: not a token, not the system, not nobody", async () => {
		const { ctx, ws, ana, input } = await setup();
		const tokenActor: Actor = {
			kind: "user",
			userId: ana.id,
			via: "api",
			token: {
				id: "t",
				workspaceId: ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		const attempt = (a: Actor | null) =>
			rejection(createToken(ctx, a as Actor, ws.id, input() as never));
		expect((await attempt(tokenActor))?.code).toBe("forbidden");
		expect((await attempt({ kind: "system" }))?.code).toBe("forbidden");
		expect((await attempt(null))?.code).toBe("unauthenticated");
		expect(await ctx.db.select().from(apiTokens)).toHaveLength(0);
	});

	it("not_found for a workspace the person is not in; validation when the input names another", async () => {
		const { ctx, ana, bob, ws, other, make, web } = await setup();
		const stranger = await seedUser(ctx);
		expect((await rejection(make({}, web(stranger.id))))?.code).toBe(
			"not_found",
		);
		await ctx.db.delete(memberships).where(eq(memberships.userId, bob.id));
		expect((await rejection(make({}, web(bob.id))))?.code).toBe("not_found");
		const e = await rejection(
			createToken(ctx, web(ana.id), ws.id, {
				workspaceId: other.id,
				name: "x",
				scope: "read",
				projectIds: null,
				expiresInDays: null,
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("workspaceId");
	});

	it("accepts the workspace slug as reference", async () => {
		const { ctx, ws, ana, web, input } = await setup();
		const t = await createToken(ctx, web(ana.id), ws.slug, input() as never);
		expect(t.workspaceId).toBe(ws.id);
	});

	it("caps active tokens per person at 50 (revoked and expired ones do not count)", async () => {
		const { ctx, ws, ana, make } = await setup();
		for (let i = 0; i < 48; i++)
			await makeApiToken(ctx, { userId: ana.id, workspaceId: ws.id });
		await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: ws.id,
			revokedAt: 1,
		});
		await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: ws.id,
			expiresAt: ctx.now() - 1,
		});
		await make({ name: "49" });
		await make({ name: "50" });
		const e = await rejection(make({ name: "51" }));
		expect(e?.code).toBe("conflict");
	});
});

describe("the cap counts OAuth authorizations as long as they can be refreshed", () => {
	it("an authorization whose access token expired but whose refresh token lives still counts", async () => {
		const { ctx, ws, ana, make } = await setup();
		const client = await makeOauthClient(ctx);
		for (let i = 0; i < 49; i++) {
			const grant = await makeApiToken(ctx, {
				userId: ana.id,
				workspaceId: ws.id,
				kind: "oauth",
				clientId: client.id,
				expiresAt: ctx.now() + 60 * 60_000,
			});
			await makeOauthRefresh(ctx, { tokenId: grant.id });
		}
		// The access tokens expire after an hour; the refresh tokens live 30 days.
		ctx.advance(2 * 60 * 60_000);
		await make({ name: "50" });
		const e = await rejection(make({ name: "51" }));
		expect(e?.code).toBe("conflict");
	});
});

describe("listTokens", () => {
	it("lists only the person's own tokens of that workspace, newest first, without secrets", async () => {
		const { ctx, ws, other, ana, bob, web, make } = await setup();
		const a = await make({ name: "A" });
		ctx.advance(1000);
		const b = await make({ name: "B" });
		await makeApiToken(ctx, {
			userId: bob.id,
			workspaceId: ws.id,
			name: "of Bob",
		});
		await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: other.id,
			name: "other space",
		});
		const list = await listTokens(ctx, web(ana.id), ws.id);
		expect(list.map((t) => t.name)).toEqual(["B", "A"]);
		expect(list.map((t) => t.id)).toEqual([b.id, a.id]);
		const json = JSON.stringify(list);
		expect(json).not.toContain(a.token);
		expect(json).not.toContain("hash");
		expect(list[0]).not.toHaveProperty("token");
	});

	it("shows revoked tokens (with revokedAt) and the OAuth client name", async () => {
		const { ctx, ws, ana, web } = await setup();
		const client = await makeOauthClient(ctx, { name: "Claude Desktop" });
		await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: ws.id,
			name: "mcp",
			kind: "oauth",
			clientId: client.id,
		});
		await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: ws.id,
			name: "old",
			revokedAt: 5,
		});
		const list = await listTokens(ctx, web(ana.id), ws.id);
		expect(list.find((t) => t.name === "mcp")).toMatchObject({
			kind: "oauth",
			clientName: "Claude Desktop",
		});
		expect(list.find((t) => t.name === "old")?.revokedAt).toBe(5);
	});

	it("a token cannot list tokens; a non member gets not_found", async () => {
		const { ctx, ws, ana, bob, web } = await setup();
		const tokenActor: Actor = {
			kind: "user",
			userId: ana.id,
			via: "api",
			token: {
				id: "t",
				workspaceId: ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		expect((await rejection(listTokens(ctx, tokenActor, ws.id)))?.code).toBe(
			"forbidden",
		);
		await ctx.db.delete(memberships).where(eq(memberships.userId, bob.id));
		expect((await rejection(listTokens(ctx, web(bob.id), ws.id)))?.code).toBe(
			"not_found",
		);
	});
});

describe("revokeToken", () => {
	it("revokes, is idempotent, and announces a targeted members event to the owner after commit", async () => {
		const { ctx, ws, ana, web, make } = await setup();
		const t = await make();
		ctx.published.length = 0;
		await revokeToken(ctx, web(ana.id), t.id);
		const [row] = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, t.id));
		expect(row?.revokedAt).toBe(ctx.now());
		expect(ctx.published).toHaveLength(1);
		expect(ctx.published[0]).toMatchObject({
			to: ana.id,
			event: { type: "members", workspaceId: ws.id },
		});
		ctx.advance(10);
		await revokeToken(ctx, web(ana.id), t.id);
		const [again] = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, t.id));
		expect(again?.revokedAt).toBe(row?.revokedAt);
	});

	it("someone else's token and an unknown id are both not_found; a token cannot revoke", async () => {
		const { ctx, ws, bob, ana, web, make } = await setup();
		const t = await make();
		expect((await rejection(revokeToken(ctx, web(bob.id), t.id)))?.code).toBe(
			"not_found",
		);
		expect((await rejection(revokeToken(ctx, web(ana.id), "nope")))?.code).toBe(
			"not_found",
		);
		const tokenActor: Actor = {
			kind: "user",
			userId: ana.id,
			via: "api",
			token: {
				id: t.id,
				workspaceId: ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		expect((await rejection(revokeToken(ctx, tokenActor, t.id)))?.code).toBe(
			"forbidden",
		);
		const [row] = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, t.id));
		expect(row?.revokedAt).toBeNull();
	});
});

describe("authenticateToken", () => {
	it("gives the actor with its token and the workspace; the actor is usable with can", async () => {
		const { ctx, ws, ana, make, pul, web2 } = await setup();
		const t = await make({
			scope: "read",
			projectIds: [pul.id],
			name: "Solo PUL",
		});
		const got = await authenticateToken(ctx, t.token, ctx.now());
		expect(got?.workspaceId).toBe(ws.id);
		expect(got?.actor).toEqual({
			kind: "user",
			userId: ana.id,
			via: "api",
			token: {
				id: t.id,
				workspaceId: ws.id,
				scope: "read",
				projectIds: [pul.id],
				clientName: null,
				name: "Solo PUL",
			},
		});
		const actor = got?.actor as Actor;
		const res = (p: { id: string }) => ({
			type: "project" as const,
			workspaceId: ws.id,
			projectId: p.id,
		});
		expect(await can(ctx, actor, "project.read", res(pul))).toBe(true);
		expect(await can(ctx, actor, "project.write", res(pul))).toBe(false);
		expect(await can(ctx, actor, "project.read", res(web2))).toBe(false);
	});

	it("takes the origin (mcp, agent session) and the OAuth client name", async () => {
		const { ctx, ws, ana } = await setup();
		const client = await makeOauthClient(ctx, { name: "Claude Desktop" });
		const row = await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: ws.id,
			kind: "oauth",
			clientId: client.id,
			prefix: "abcd1234",
			hash: await ctx.sha256(`ocicat_oat_abcd1234_${"x".repeat(32)}`),
		});
		const got = await authenticateToken(
			ctx,
			`ocicat_oat_abcd1234_${"x".repeat(32)}`,
			ctx.now(),
			{ via: "mcp", agentSessionId: "s1" },
		);
		expect(got?.actor).toMatchObject({
			via: "mcp",
			agentSessionId: "s1",
			token: { id: row.id, clientName: "Claude Desktop" },
		});
	});

	it("null for malformed, unknown, wrong-secret and refresh tokens", async () => {
		const { ctx, make } = await setup();
		const t = await make();
		const parsed = parseToken(t.token);
		const wrong = `ocicat_pat_${parsed?.prefix}_${"A".repeat(32)}`;
		for (const raw of [
			"",
			"nope",
			"ocicat_pat_",
			`${t.token}x`,
			t.token.toUpperCase(),
			wrong,
			`ocicat_pat_zzzzzzzz_${"A".repeat(32)}`,
			t.token.replace("ocicat_pat_", "ocicat_ort_"),
			t.token.replace("ocicat_pat_", "ocicat_oat_"),
		])
			expect(await authenticateToken(ctx, raw, ctx.now())).toBeNull();
		expect(await authenticateToken(ctx, t.token, ctx.now())).not.toBeNull();
	});

	it("compares the hashes with the constant-time helper", async () => {
		const { ctx, make } = await setup();
		const t = await make();
		vi.mocked(tokensEqual).mockClear();
		await authenticateToken(ctx, t.token, ctx.now());
		expect(tokensEqual).toHaveBeenCalledTimes(1);
	});

	it("null once revoked", async () => {
		const { ctx, ana, web, make } = await setup();
		const t = await make();
		await revokeToken(ctx, web(ana.id), t.id);
		expect(await authenticateToken(ctx, t.token, ctx.now())).toBeNull();
	});

	it("null from the expiry instant on, valid the millisecond before", async () => {
		const { ctx, make } = await setup();
		const t = await make({ expiresInDays: 7 });
		expect(
			await authenticateToken(ctx, t.token, ctx.now() + 7 * DAY - 1),
		).not.toBeNull();
		expect(
			await authenticateToken(ctx, t.token, ctx.now() + 7 * DAY),
		).toBeNull();
	});

	it("null when the person is disabled, and valid again if re-enabled", async () => {
		const { ctx, ana, make } = await setup();
		const t = await make();
		await ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, ana.id));
		expect(await authenticateToken(ctx, t.token, ctx.now())).toBeNull();
		await ctx.db
			.update(users)
			.set({ disabledAt: null })
			.where(eq(users.id, ana.id));
		expect(await authenticateToken(ctx, t.token, ctx.now())).not.toBeNull();
	});

	it("null when the person was removed from the workspace", async () => {
		const { ctx, ws, ana, make } = await setup();
		const t = await make();
		await ctx.db.delete(memberships).where(eq(memberships.userId, ana.id));
		expect(await authenticateToken(ctx, t.token, ctx.now())).toBeNull();
		expect(ws.id).toBeTruthy();
	});

	it("a corrupt project list fails closed: the token sees no project", async () => {
		const { ctx, ws, ana } = await setup();
		const raw = `ocicat_pat_abcd5678_${"y".repeat(32)}`;
		await makeApiToken(ctx, {
			userId: ana.id,
			workspaceId: ws.id,
			prefix: "abcd5678",
			hash: await ctx.sha256(raw),
			projectIds: "{not json",
		});
		const got = await authenticateToken(ctx, raw, ctx.now());
		expect(got?.actor).toMatchObject({ token: { projectIds: [] } });
	});

	it("is cheap: a repeated call within a minute is read-only and 2 queries at most", async () => {
		const { ctx, make } = await setup();
		const t = await make();
		await authenticateToken(ctx, t.token, ctx.now());
		const warm = await countQueries(ctx, (c) =>
			authenticateToken(c, t.token, c.now() + 1000),
		);
		expect(warm.queries).toBeLessThanOrEqual(2);
		const miss = await countQueries(ctx, (c) =>
			authenticateToken(c, `ocicat_pat_zzzzzzzz_${"A".repeat(32)}`, c.now()),
		);
		expect(miss.queries).toBe(1);
		const bad = await countQueries(ctx, (c) =>
			authenticateToken(c, "garbage", c.now()),
		);
		expect(bad.queries).toBe(0);
	});
});

describe("touchToken (last_used_at at most every 60 s)", () => {
	it("authenticating marks the first use, then waits a minute", async () => {
		const { ctx, make } = await setup();
		const t = await make();
		const last = async () =>
			(await ctx.db.select().from(apiTokens).where(eq(apiTokens.id, t.id)))[0]
				?.lastUsedAt;
		expect(await last()).toBeNull();
		await authenticateToken(ctx, t.token, ctx.now());
		const first = ctx.now();
		expect(await last()).toBe(first);
		ctx.advance(59_000);
		await authenticateToken(ctx, t.token, ctx.now());
		expect(await last()).toBe(first);
		ctx.advance(1_000);
		await authenticateToken(ctx, t.token, ctx.now());
		expect(await last()).toBe(ctx.now());
	});

	it("touchToken alone obeys the same window; a missing id is harmless", async () => {
		const { ctx, make } = await setup();
		const t = await make();
		await touchToken(ctx, t.id);
		const at = ctx.now();
		ctx.advance(30_000);
		await touchToken(ctx, t.id);
		const [row] = await ctx.db
			.select()
			.from(apiTokens)
			.where(eq(apiTokens.id, t.id));
		expect(row?.lastUsedAt).toBe(at);
		await touchToken(ctx, "nope");
	});
});

describe("tokenStillValid (for open connections)", () => {
	it("true while live; false when revoked, expired, disabled, removed or unknown", async () => {
		const { ctx, ana, web, make } = await setup();
		const live = await make();
		expect(await tokenStillValid(ctx, live.id)).toBe(true);
		const short = await make({ expiresInDays: 7, name: "short" });
		expect(await tokenStillValid(ctx, short.id)).toBe(true);
		ctx.advance(7 * DAY);
		expect(await tokenStillValid(ctx, short.id)).toBe(false);
		await ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, ana.id));
		expect(await tokenStillValid(ctx, live.id)).toBe(false);
		await ctx.db
			.update(users)
			.set({ disabledAt: null })
			.where(eq(users.id, ana.id));
		expect(await tokenStillValid(ctx, live.id)).toBe(true);
		await revokeToken(ctx, web(ana.id), live.id);
		expect(await tokenStillValid(ctx, live.id)).toBe(false);
		expect(await tokenStillValid(ctx, "nope")).toBe(false);
	});

	it("with a hash, only while the token's secret is still that one (a rotation ends it)", async () => {
		const { ctx, make } = await setup();
		const t = await make();
		const hash = await ctx.sha256(t.token);
		expect(await tokenStillValid(ctx, t.id, undefined, hash)).toBe(true);
		await ctx.db
			.update(apiTokens)
			.set({ hash: "0".repeat(64) })
			.where(eq(apiTokens.id, t.id));
		expect(await tokenStillValid(ctx, t.id)).toBe(true);
		expect(await tokenStillValid(ctx, t.id, undefined, hash)).toBe(false);
	});

	it("false for a person removed from the workspace", async () => {
		const { ctx, ana, make } = await setup();
		const t = await make();
		await ctx.db.delete(memberships).where(eq(memberships.userId, ana.id));
		expect(await tokenStillValid(ctx, t.id)).toBe(false);
	});
});

describe("a write token of someone demoted to guest (final wave M12)", () => {
	it("keeps opening the door but writes nothing: the role decides, not the token's scope", async () => {
		const { ctx, ws, ana, pul, make } = await setup();
		const t = await make({ scope: "write" });
		await ctx.db
			.update(memberships)
			.set({ role: "guest" })
			.where(eq(memberships.userId, ana.id));
		// A guest with a grant still reads the project, so the refusal is about writing.
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: pul.id, userId: ana.id, createdAt: 0 });
		const got = await authenticateToken(ctx, t.token, ctx.now());
		expect(got).not.toBeNull();
		const actor = got?.actor as Actor;
		expect(
			await can(ctx, actor, "project.read", {
				type: "project",
				workspaceId: ws.id,
				projectId: pul.id,
			}),
		).toBe(true);
		expect(
			await can(ctx, actor, "project.write", {
				type: "project",
				workspaceId: ws.id,
				projectId: pul.id,
			}),
		).toBe(false);
		const e = await rejection(
			createTask(ctx, actor, { projectId: pul.id, title: "No" }),
		);
		expect(e?.code).toBe("forbidden");
	});
});

describe("currentTokenActor", () => {
	async function held(over: Record<string, unknown> = {}) {
		const w = await setup();
		const made = await w.make(over);
		const found = await authenticateToken(w.ctx, made.token, w.ctx.now(), {
			via: "mcp",
			agentSessionId: `${made.prefix}.mcp-abc`,
		});
		const actor = JSON.parse(JSON.stringify(found?.actor)) as Extract<
			Actor,
			{ kind: "user" }
		>;
		return { ...w, made, actor };
	}

	it("is the same actor while the token opens the door", async () => {
		for (const scope of ["read", "write"]) {
			const w = await held({ scope });
			expect(await currentTokenActor(w.ctx, w.actor)).toEqual(w.actor);
		}
	});

	it("takes the token's name from the database and keeps the name a client reported", async () => {
		const w = await held();
		const given = structuredClone(w.actor);
		Object.assign(given.token ?? {}, { name: "Other", clientName: "Agent" });
		const now = await currentTokenActor(w.ctx, given);
		expect(now).toMatchObject({
			via: "mcp",
			token: { name: "Laptop", clientName: "Agent" },
		});
	});

	it("is nobody once revoked, expired, disabled or out of the workspace", async () => {
		const changes: Array<(w: Awaited<ReturnType<typeof held>>) => unknown> = [
			(w) =>
				w.ctx.db
					.update(apiTokens)
					.set({ revokedAt: w.ctx.now() })
					.where(eq(apiTokens.id, w.made.id)),
			(w) =>
				w.ctx.db
					.update(apiTokens)
					.set({ expiresAt: w.ctx.now() })
					.where(eq(apiTokens.id, w.made.id)),
			(w) =>
				w.ctx.db
					.update(users)
					.set({ disabledAt: w.ctx.now() })
					.where(eq(users.id, w.ana.id)),
			(w) =>
				w.ctx.db.delete(memberships).where(eq(memberships.userId, w.ana.id)),
		];
		for (const change of changes) {
			const w = await held();
			await change(w);
			expect(await currentTokenActor(w.ctx, w.actor)).toBeNull();
		}
	});

	it("is nobody when what it claims is not the token's", async () => {
		const w = await held({ scope: "read" });
		const token = w.actor.token;
		if (!token) throw new Error("no token");
		const forged: unknown[] = [
			null,
			undefined,
			"ana",
			{ kind: "system" },
			{ ...w.actor, token: undefined },
			{ ...w.actor, token: null },
			{ ...w.actor, userId: w.bob.id },
			{ ...w.actor, agentSessionId: "AAAAAAAA.mcp-abc" },
			{ ...w.actor, agentSessionId: 7 },
			{ ...w.actor, token: { ...token, id: "x" } },
			{ ...w.actor, token: { ...token, id: 7 } },
			{ ...w.actor, token: { ...token, scope: "write" } },
			{ ...w.actor, token: { ...token, workspaceId: w.other.id } },
			{ ...w.actor, token: { ...token, projectIds: [w.pul.id] } },
			{ ...w.actor, token: { ...token, projectIds: undefined } },
		];
		for (const given of forged)
			expect(await currentTokenActor(w.ctx, given as Actor)).toBeNull();
	});

	it("takes the agent session of a direct call, or of REST, and nothing else", async () => {
		const w = await held();
		const { prefix } = w.made;
		const as = (agentSessionId: unknown) =>
			currentTokenActor(w.ctx, { ...w.actor, agentSessionId } as Actor);
		for (const ok of [
			`${prefix}.mcp-AAAAAAAAAAAAAAAA`,
			`${prefix}.ci_run.7-b`,
			`${prefix}.${"a".repeat(40)}`,
		])
			expect(await as(ok)).toMatchObject({ agentSessionId: ok });
		for (const bad of [
			"",
			prefix,
			`${prefix}.`,
			`${prefix}.${"a".repeat(41)}`,
			`${prefix}.${"a".repeat(100_000)}`,
			`${prefix}.mcp-abc\n`,
			`${prefix}.with space`,
			`${prefix}.naïve`,
			`${prefix}x.mcp-abc`,
		])
			expect(await as(bad)).toBeNull();
	});

	it.each([
		["evil\nname\u0007", "evilname"],
		["  Agent  ", "Agent"],
		["\u0000\u007f ", null],
		["", null],
		["🙂".repeat(80), "🙂".repeat(60)],
		[7, null],
	])(
		"cleans the client's own name like a direct call: %j",
		async (sent, kept) => {
			const w = await held();
			const given = structuredClone(w.actor);
			Object.assign(given.token ?? {}, { clientName: sent });
			const now = await currentTokenActor(w.ctx, given);
			expect(now?.kind === "user" ? now.token?.clientName : "nobody").toBe(
				kept,
			);
		},
	);

	it("a limited token stays as limited", async () => {
		const w = await setup();
		const made = await w.make({ projectIds: [w.pul.id] });
		const found = await authenticateToken(w.ctx, made.token, w.ctx.now());
		const given = found?.actor as Extract<Actor, { kind: "user" }>;
		expect(await currentTokenActor(w.ctx, given)).toMatchObject({
			token: { projectIds: [w.pul.id] },
		});
		const wide = structuredClone(given);
		Object.assign(wide.token ?? {}, { projectIds: null });
		expect(await currentTokenActor(w.ctx, wide)).toBeNull();
	});
});
