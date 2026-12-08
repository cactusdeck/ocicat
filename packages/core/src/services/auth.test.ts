import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { instanceSettings, sessions, users } from "../db/schema";
import { runTx } from "../db/tx";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
	waitForMail,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx, testEngine } from "../testing/harness";
import {
	getMe,
	login,
	logout,
	resolveSession,
	revokeUserSessions,
	signInPerson,
} from "./auth";
import { confirmPasswordReset, requestPasswordReset } from "./passwordReset";
import { changePassword, updateProfile } from "./users";

const DAY = 86_400_000;

describe("login", () => {
	it("normalizes the email on both sides", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx, { email: " Ana@Equipo.com " });
		const r = await login(
			ctx,
			{ email: "ana@equipo.COM", password: input.password },
			{ userAgent: "vitest" },
		);
		expect(r.user.email).toBe("ana@equipo.com");
		const [row] = await ctx.db
			.select()
			.from(sessions)
			.where(eq(sessions.userId, r.user.id));
		expect(row).toBeDefined();
		expect(await resolveSession(ctx, r.sessionToken)).not.toBeNull();
	});

	it("stores only the hash of the token", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const rows = await ctx.db.select().from(sessions);
		expect(rows.map((r) => r.tokenHash)).not.toContain(sessionToken);
		expect(rows.map((r) => r.tokenHash)).toContain(
			await ctx.sha256(sessionToken),
		);
	});

	it("gives the same error for wrong password, unknown email, agents, no-password and disabled users", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		await seedUser(ctx, {
			email: "bot@x.com",
			kind: "agent",
			passwordHash: "test-hash:secretsecret",
		});
		await seedUser(ctx, { email: "oauth@x.com" });
		await seedUser(ctx, {
			email: "off@x.com",
			passwordHash: "test-hash:secretsecret",
			disabledAt: 1,
		});
		const errs = [];
		for (const [email, password] of [
			[input.email, "wrong password"],
			["nobody@x.com", "whatever"],
			["bot@x.com", "secretsecret"],
			["oauth@x.com", "secretsecret"],
			["off@x.com", "secretsecret"],
		] as const) {
			errs.push(
				await login(ctx, { email, password }, {}).then(
					() => null,
					(e) => e,
				),
			);
		}
		for (const e of errs) {
			expect(e).toMatchObject({
				code: "unauthenticated",
				text: { es: "Correo o contraseña incorrectos" },
			});
		}
	});

	it("always runs one verify, even for unknown emails", async () => {
		const ctx = await createTestCtx();
		let calls = 0;
		const verify = ctx.hasher.verify;
		ctx.hasher.verify = async (...a) => {
			calls++;
			return verify(...a);
		};
		await login(ctx, { email: "nobody@x.com", password: "x" }, {}).catch(
			() => {},
		);
		expect(calls).toBe(1);
	});
});

describe("resolveSession", () => {
	it("resolves a live session to a web actor", async () => {
		const ctx = await createTestCtx();
		const { sessionToken, user } = await seedSetup(ctx);
		const r = await resolveSession(ctx, sessionToken);
		expect(r?.user.id).toBe(user.id);
		expect(r?.actor).toMatchObject({
			kind: "user",
			userId: user.id,
			via: "web",
		});
		expect(r?.actor.kind === "user" && r.actor.sessionId).toBeTruthy();
	});

	it("returns null for unknown tokens", async () => {
		const ctx = await createTestCtx();
		await seedSetup(ctx);
		expect(await resolveSession(ctx, "nope")).toBeNull();
		expect(await resolveSession(ctx, "")).toBeNull();
	});

	it("returns null after logout", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const r = await resolveSession(ctx, sessionToken);
		await logout(ctx, expectDefined(r).actor);
		expect(await resolveSession(ctx, sessionToken)).toBeNull();
	});

	it("returns null after 31 days", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		ctx.advance(31 * DAY);
		expect(await resolveSession(ctx, sessionToken)).toBeNull();
	});

	it("returns null for a session row whose user is not a person (final wave M10)", async () => {
		const ctx = await createTestCtx();
		const { sessionToken, user } = await seedSetup(ctx);
		await ctx.db
			.update(users)
			.set({ kind: "agent" })
			.where(eq(users.id, user.id));
		expect(await resolveSession(ctx, sessionToken)).toBeNull();
	});

	it("returns null when the user is disabled", async () => {
		const ctx = await createTestCtx();
		const { sessionToken, user } = await seedSetup(ctx);
		const { users } = await import("../db/schema");
		await ctx.db
			.update(users)
			.set({ disabledAt: ctx.now() })
			.where(eq(users.id, user.id));
		expect(await resolveSession(ctx, sessionToken)).toBeNull();
	});

	it("extends the session at 20 days but not at 5", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const expiry = async () =>
			expectDefined((await ctx.db.select().from(sessions))[0]).expiresAt;
		const first = await expiry();
		ctx.advance(5 * DAY);
		await resolveSession(ctx, sessionToken);
		expect(await expiry()).toBe(first);
		ctx.advance(15 * DAY); // 20 days in: 10 left, under 15
		await resolveSession(ctx, sessionToken);
		expect(await expiry()).toBe(ctx.now() + 30 * DAY);
		expect(await expiry()).toBeGreaterThan(first);
	});

	it("touches last_seen_at at most once per minute", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const seen = async () =>
			expectDefined((await ctx.db.select().from(sessions))[0]).lastSeenAt;
		const t0 = await seen();
		ctx.advance(30_000);
		await resolveSession(ctx, sessionToken);
		expect(await seen()).toBe(t0);
		ctx.advance(30_000);
		await resolveSession(ctx, sessionToken);
		expect(await seen()).toBe(t0 + 60_000);
	});
});

describe("logout and revokeUserSessions", () => {
	it("logout is a no-op for system actors and actors without a session", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		await logout(ctx, { kind: "system" });
		await logout(ctx, { kind: "user", userId: user.id, via: "api" });
		expect(await ctx.db.select().from(sessions)).toHaveLength(1);
	});

	it("revokes all but the excepted session", async () => {
		const ctx = await createTestCtx();
		const { user, input, sessionToken } = await seedSetup(ctx);
		const second = await login(
			ctx,
			{ email: input.email, password: input.password },
			{},
		);
		const keep = await resolveSession(ctx, sessionToken);
		const keepActor = expectDefined(keep).actor;
		const sid = keepActor.kind === "user" ? keepActor.sessionId : undefined;
		await revokeUserSessions(ctx, user.id, sid);
		expect(await resolveSession(ctx, second.sessionToken)).toBeNull();
		expect(await resolveSession(ctx, sessionToken)).not.toBeNull();
		await revokeUserSessions(ctx, user.id);
		expect(await resolveSession(ctx, sessionToken)).toBeNull();
	});
});

describe("getMe", () => {
	it("lists memberships ordered by workspace name", async () => {
		const ctx = await createTestCtx();
		const { user, workspace } = await seedSetup(ctx, {
			workspaceName: "Mango",
		});
		const a = await seedWorkspace(ctx, { name: "Alfa" });
		await seedMembership(ctx, {
			workspaceId: a.id,
			userId: user.id,
			role: "guest",
		});
		const me = await getMe(ctx, { kind: "user", userId: user.id, via: "web" });
		expect(me.user.id).toBe(user.id);
		expect(me.workspaces.map((w) => [w.workspace.name, w.role])).toEqual([
			["Alfa", "guest"],
			["Mango", "admin"],
		]);
		expect(expectDefined(me.workspaces[1]).workspace.id).toBe(workspace.id);
	});

	it("rejects system actors", async () => {
		const ctx = await createTestCtx();
		await expect(getMe(ctx, { kind: "system" })).rejects.toMatchObject({
			code: "unauthenticated",
		});
	});
});

describe("concurrent logins", () => {
	it("5 concurrent logins for one user all succeed and create 5 sessions", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		const before = (await ctx.db.select().from(sessions)).length;
		const results = await Promise.all(
			Array.from({ length: 5 }, () =>
				login(ctx, { email: input.email, password: input.password }, {}),
			),
		);
		expect(new Set(results.map((r) => r.sessionToken)).size).toBe(5);
		expect((await ctx.db.select().from(sessions)).length).toBe(before + 5);
	});
});

describe("write queue with a file-backed database", () => {
	const hold = () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		return { gate, release };
	};
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

	// PGlite has a single session: there a plain read waits for the open
	// transaction. A real PostgreSQL (PULSO_TEST_DB=postgres) answers it.
	it.skipIf(testEngine() === "pglite")(
		"resolveSession (plain read) works while a transaction is open",
		async () => {
			const ctx = await createTestCtx();
			const { sessionToken, user } = await seedSetup(ctx);
			const { gate, release } = hold();
			const open = runTx(ctx, async (tx) => {
				await tx.insert(instanceSettings).values({ key: "k", value: "v" });
				await gate;
			});
			await sleep(10);
			const r = await resolveSession(ctx, sessionToken);
			expect(r?.user.id).toBe(user.id);
			release();
			await open;
		},
	);

	it("login waits for an open transaction and then completes", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		const { gate, release } = hold();
		const open = runTx(ctx, async (tx) => {
			await tx.insert(instanceSettings).values({ key: "k", value: "v" });
			await gate;
		});
		await sleep(10);
		let done = false;
		const pending = login(
			ctx,
			{ email: input.email, password: input.password },
			{},
		).then((r) => {
			done = true;
			return r;
		});
		await sleep(30);
		expect(done).toBe(false);
		release();
		await open;
		expect((await pending).sessionToken).toBeTruthy();
		expect(done).toBe(true);
	});

	it("20 concurrent logins, profile updates and session refreshes all succeed", async () => {
		const ctx = await createTestCtx();
		const { input, sessionToken, user } = await seedSetup(ctx);
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		const calls: Promise<unknown>[] = [];
		for (let i = 0; i < 10; i++)
			calls.push(
				login(ctx, { email: input.email, password: input.password }, {}),
			);
		for (let i = 0; i < 5; i++)
			calls.push(updateProfile(ctx, actor, { name: `Ana ${i}` }));
		for (let i = 0; i < 5; i++) {
			ctx.advance(61_000); // forces a last_seen write each time
			calls.push(resolveSession(ctx, sessionToken));
		}
		const results = await Promise.allSettled(calls);
		expect(results.filter((r) => r.status === "rejected")).toEqual([]);
		expect(await ctx.db.select().from(sessions)).toHaveLength(11);
	});
});

describe("login races", () => {
	/** Makes the first password check wait until `release()` is called. */
	function gateVerify(ctx: TestCtx) {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let entered: () => void = () => {};
		const inVerify = new Promise<void>((r) => {
			entered = r;
		});
		const verify = ctx.hasher.verify;
		let first = true;
		ctx.hasher.verify = async (pw, stored) => {
			const ok = await verify(pw, stored);
			if (first) {
				first = false;
				entered();
				await gate;
			}
			return ok;
		};
		return { release, inVerify };
	}

	it("issues no session when a password reset commits during the check", async () => {
		const ctx = await createTestCtx();
		const { input, user } = await seedSetup(ctx);
		const { release, inVerify } = gateVerify(ctx);
		const attempt = login(
			ctx,
			{ email: input.email, password: input.password },
			{},
		);
		const settled = attempt.then(
			(r) => r,
			(e) => e,
		);
		await inVerify;
		await requestPasswordReset(ctx, { email: input.email });
		await waitForMail(ctx);
		const link = expectDefined(ctx.sent[0]).text.match(/\/reset\/(\S+)/);
		await confirmPasswordReset(ctx, {
			token: expectDefined(link)[1] as string,
			password: "a brand new password",
		});
		release();
		expect(await settled).toMatchObject({ code: "unauthenticated" });
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, user.id)),
		).toHaveLength(0);
	});

	it("issues no session when the password changes during the check", async () => {
		const ctx = await createTestCtx();
		const { input, sessionToken } = await seedSetup(ctx);
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		const { release, inVerify } = gateVerify(ctx);
		const settled = login(
			ctx,
			{ email: input.email, password: input.password },
			{},
		).then(
			(r) => r,
			(e) => e,
		);
		await inVerify;
		await changePassword(ctx, me.actor, {
			currentPassword: input.password,
			newPassword: "a brand new password",
		});
		release();
		expect(await settled).toMatchObject({ code: "unauthenticated" });
		expect(await ctx.db.select().from(sessions)).toHaveLength(1);
	});

	it("issues no session when the user is disabled during the check", async () => {
		const ctx = await createTestCtx();
		const { input, user } = await seedSetup(ctx);
		const { release, inVerify } = gateVerify(ctx);
		const settled = login(
			ctx,
			{ email: input.email, password: input.password },
			{},
		).then(
			(r) => r,
			(e) => e,
		);
		await inVerify;
		await ctx.db
			.update(users)
			.set({ disabledAt: ctx.now() })
			.where(eq(users.id, user.id));
		release();
		expect(await settled).toMatchObject({ code: "unauthenticated" });
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, user.id)),
		).toHaveLength(1);
	});
});

describe("signInPerson", () => {
	it("gives an enabled person a session that resolves", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const token = await signInPerson(ctx, user.id, { userAgent: "UA" });
		expect((await resolveSession(ctx, token))?.user.id).toBe(user.id);
	});

	it("refuses a disabled person, an agent and nobody with forbidden, writing nothing", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const agent = await seedUser(ctx, { kind: "agent" });
		await ctx.db
			.update(users)
			.set({ disabledAt: ctx.now() })
			.where(eq(users.id, user.id));
		const before = (await ctx.db.select().from(sessions)).length;
		for (const id of [user.id, agent.id, "no-such-user"])
			await expect(signInPerson(ctx, id)).rejects.toMatchObject({
				code: "forbidden",
			});
		expect(await ctx.db.select().from(sessions)).toHaveLength(before);
	});
});
