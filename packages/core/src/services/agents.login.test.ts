import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	memberships,
	oauthAccounts,
	passwordResets,
	sessions,
	users,
} from "../db/schema";
import { seedInvitation } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { claimWorkspaceAdmin, setInstanceAdmin } from "./admin";
import { createAgent } from "./agents";
import { createSession, login } from "./auth";
import { acceptInvitation } from "./invitations";
import { setUserDisabled, updateMember } from "./members";
import { loginWithProvider } from "./oauthLogin";
import {
	confirmPasswordReset,
	createMemberPasswordResetLink,
	requestPasswordReset,
} from "./passwordReset";

const err = (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: { code: string; message: string; details?: unknown }) => ({
			code: e.code,
			message: e.message,
			details: e.details,
		}),
	);

/** An agent made through the service, then doctored to look as attractive as possible to a login path. */
async function setup() {
	const s = await setupTasks();
	const bot = await createAgent(s.ctx, as(s.ana.id), {
		workspaceId: s.ws.id,
		name: "Bot",
	});
	await s.ctx.db
		.update(users)
		.set({
			email: "bot@x.com",
			passwordHash: "test-hash:secretsecret",
			emailVerifiedAt: 1,
		})
		.where(eq(users.id, bot.id));
	return { ...s, bot };
}

describe("an agent can never log in: every door answers as for an unknown person", () => {
	it("password login", async () => {
		const { ctx, bot } = await setup();
		const agent = await err(
			login(ctx, { email: "bot@x.com", password: "secretsecret" }),
		);
		const unknown = await err(
			login(ctx, { email: "nobody@x.com", password: "secretsecret" }),
		);
		expect(agent).toEqual(unknown);
		expect(agent?.code).toBe("unauthenticated");
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, bot.id)),
		).toHaveLength(0);
	});

	it("password login still spends one verification (no timing shortcut)", async () => {
		const { ctx } = await setup();
		let calls = 0;
		const verify = ctx.hasher.verify;
		ctx.hasher.verify = async (...a) => {
			calls++;
			return verify(...a);
		};
		await login(ctx, { email: "bot@x.com", password: "x" }).catch(() => {});
		await login(ctx, { email: "nobody@x.com", password: "x" }).catch(() => {});
		expect(calls).toBe(2);
	});

	it("reset request: no mail, no reset row, same silent answer", async () => {
		const { ctx } = await setup();
		await expect(
			requestPasswordReset(ctx, { email: "bot@x.com" }),
		).resolves.toBeUndefined();
		await expect(
			requestPasswordReset(ctx, { email: "nobody@x.com" }),
		).resolves.toBeUndefined();
		await new Promise((r) => setTimeout(r, 20));
		expect(ctx.sent).toHaveLength(0);
		expect(await ctx.db.select().from(passwordResets)).toHaveLength(0);
	});

	it("reset confirmation with a link forged for the agent fails like a dead link and sets no password", async () => {
		const { ctx, bot } = await setup();
		await ctx.db
			.update(users)
			.set({ passwordHash: null })
			.where(eq(users.id, bot.id));
		await ctx.db.insert(passwordResets).values({
			id: "r1",
			userId: bot.id,
			tokenHash: await ctx.sha256("forged"),
			createdAt: ctx.now(),
			expiresAt: ctx.now() + 60_000,
			usedAt: null,
			verifiesEmail: true,
		});
		const agent = await err(
			confirmPasswordReset(ctx, {
				token: "forged",
				password: "a brand new password",
			}),
		);
		const dead = await err(
			confirmPasswordReset(ctx, {
				token: "never-issued",
				password: "a brand new password",
			}),
		);
		expect(agent).toEqual(dead);
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bot.id));
		expect(row?.passwordHash).toBeNull();
	});

	it("an admin cannot mint a reset link for an agent", async () => {
		const { ctx, ana, ws, bot } = await setup();
		const e = await err(
			createMemberPasswordResetLink(ctx, as(ana.id), ws.id, bot.id),
		);
		expect(e?.code).toBe("validation");
		expect(await ctx.db.select().from(passwordResets)).toHaveLength(0);
	});

	it("OAuth: a linked identity of an agent logs nobody in, exactly like an unlinked identity", async () => {
		const { ctx, bot } = await setup();
		await ctx.db.insert(oauthAccounts).values({
			provider: "google",
			providerUserId: "g-bot",
			userId: bot.id,
			createdAt: 1,
		});
		const linked = await err(
			loginWithProvider(ctx, {
				provider: "google",
				providerUserId: "g-bot",
				email: "x@y.com",
				emailVerified: true,
				name: "Bot",
			}),
		);
		const unknown = await err(
			loginWithProvider(ctx, {
				provider: "google",
				providerUserId: "g-other",
				email: "x@y.com",
				emailVerified: true,
				name: "Bot",
			}),
		);
		expect(linked).toEqual(unknown);
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, bot.id)),
		).toHaveLength(0);
	});

	it("OAuth: a verified e-mail equal to the agent's is not linked to it", async () => {
		const { ctx, bot } = await setup();
		const e = await err(
			loginWithProvider(ctx, {
				provider: "github",
				providerUserId: "gh-1",
				email: "bot@x.com",
				emailVerified: true,
				name: "Bot",
			}),
		);
		const unknown = await err(
			loginWithProvider(ctx, {
				provider: "github",
				providerUserId: "gh-2",
				email: "nobody@x.com",
				emailVerified: true,
				name: "Bot",
			}),
		);
		expect(e).toEqual(unknown);
		expect(await ctx.db.select().from(oauthAccounts)).toHaveLength(0);
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bot.id));
		expect(row?.passwordHash).toBe("test-hash:secretsecret"); // untouched
	});

	it("invitations: an agent cannot accept one, and it answers as without a session", async () => {
		const { ctx, ana, ws, bot } = await setup();
		const inv = await seedInvitation(ctx, {
			workspaceId: ws.id,
			createdBy: ana.id,
		});
		const e = await err(acceptInvitation(ctx, as(bot.id), inv.token, {}));
		expect(e?.code).toBe("unauthenticated");
		expect(
			await ctx.db
				.select()
				.from(memberships)
				.where(eq(memberships.userId, bot.id)),
		).toHaveLength(1);
	});

	it("session minting itself refuses an agent (last gate)", async () => {
		const { ctx, bot } = await setup();
		const e = await err(createSession(ctx, ctx.db, bot.id));
		expect(e?.code).toBe("unauthenticated");
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, bot.id)),
		).toHaveLength(0);
	});
});

describe("an agent can never administer", () => {
	it("updateMember to admin and setInstanceAdmin give validation", async () => {
		const { ctx, ana, ws, bot } = await setup();
		expect(
			await err(
				updateMember(ctx, as(ana.id), ws.id, bot.id, { role: "admin" }),
			),
		).toMatchObject({
			code: "validation",
			details: { field: "role" },
		});
		expect(
			await err(
				setInstanceAdmin(ctx, as(ana.id), bot.id, { isInstanceAdmin: true }),
			),
		).toMatchObject({ code: "validation", details: { field: "userId" } });
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bot.id));
		expect(row?.isInstanceAdmin).toBe(false);
	});

	it('"join as admin" refuses an agent even if it were flagged as instance admin by hand', async () => {
		const { ctx, ws, bot } = await setup();
		await ctx.db
			.update(users)
			.set({ isInstanceAdmin: true })
			.where(eq(users.id, bot.id));
		await ctx.db.delete(memberships).where(eq(memberships.userId, bot.id));
		expect(
			await err(claimWorkspaceAdmin(ctx, as(bot.id), ws.id)),
		).toMatchObject({
			code: "validation",
		});
		expect(
			await ctx.db
				.select()
				.from(memberships)
				.where(eq(memberships.userId, bot.id)),
		).toHaveLength(0);
	});

	it("instance toggles on an agent: disabling works, it never becomes a login", async () => {
		const { ctx, ana, bot } = await setup();
		await setUserDisabled(ctx, as(ana.id), bot.id, true);
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bot.id));
		expect(row?.disabledAt).not.toBeNull();
	});
});
