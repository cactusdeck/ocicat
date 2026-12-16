import type { OcicatError } from "@ocicat/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
	invitations,
	memberships,
	oauthAccounts,
	passwordResets,
	sessions,
	users,
} from "../db/schema";
import {
	credentialsLeft,
	makeCredentials,
} from "../testing/credentialFixtures";
import {
	expectDefined,
	seedInvitation,
	seedMembership,
	seedSetup,
	seedUser,
	waitForMail,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { login, resolveSession } from "./auth";
import { acceptInvitation } from "./invitations";
import { loginWithProvider } from "./oauthLogin";
import {
	confirmPasswordReset,
	createPasswordResetLink,
	requestPasswordReset,
} from "./passwordReset";

const identity = (
	over: Partial<Parameters<typeof loginWithProvider>[1]> = {},
) =>
	({
		provider: "google",
		providerUserId: "g-1",
		email: "Luz@Example.com",
		emailVerified: true,
		name: "Luz",
		...over,
	}) as Parameters<typeof loginWithProvider>[1];

async function expectError(p: Promise<unknown>, code: string, msg?: string) {
	const err = await p.then(
		() => null,
		(e: unknown) => e as OcicatError,
	);
	expect(err?.code).toBe(code);
	if (msg) expect(err?.text?.es).toContain(msg);
}

async function links(ctx: TestCtx) {
	return ctx.db.select().from(oauthAccounts);
}

describe("loginWithProvider", () => {
	it("logs in through an existing link and returns a working session", async () => {
		const ctx = await createTestCtx();
		const u = await seedUser(ctx, { email: "another@example.com" });
		await ctx.db.insert(oauthAccounts).values({
			provider: "google",
			providerUserId: "g-1",
			userId: u.id,
			createdAt: 1,
		});
		const r = await loginWithProvider(ctx, identity({ email: "x@y.com" }));
		expect(r.user.id).toBe(u.id);
		const resolved = await resolveSession(ctx, r.sessionToken);
		expect(resolved?.user.id).toBe(u.id);
	});

	it("an existing link works even when the provider email is not verified", async () => {
		const ctx = await createTestCtx();
		const u = await seedUser(ctx);
		await ctx.db.insert(oauthAccounts).values({
			provider: "github",
			providerUserId: "42",
			userId: u.id,
			createdAt: 1,
		});
		const r = await loginWithProvider(
			ctx,
			identity({
				provider: "github",
				providerUserId: "42",
				emailVerified: false,
			}),
		);
		expect(r.user.id).toBe(u.id);
	});

	it("refuses a linked but disabled account", async () => {
		const ctx = await createTestCtx();
		const u = await seedUser(ctx, { disabledAt: 5 });
		await ctx.db.insert(oauthAccounts).values({
			provider: "google",
			providerUserId: "g-1",
			userId: u.id,
			createdAt: 1,
		});
		await expectError(loginWithProvider(ctx, identity()), "forbidden");
		expect(await ctx.db.select().from(sessions)).toHaveLength(0);
	});

	it("links by verified email (case-insensitive) and logs in", async () => {
		const ctx = await createTestCtx();
		const u = await seedUser(ctx, { email: "luz@example.com" });
		const r = await loginWithProvider(ctx, identity());
		expect(r.user.id).toBe(u.id);
		const rows = await links(ctx);
		expect(rows).toEqual([
			expect.objectContaining({
				provider: "google",
				providerUserId: "g-1",
				userId: u.id,
			}),
		]);
		// second time goes through the link
		const again = await loginWithProvider(
			ctx,
			identity({ email: "no@one.com" }),
		);
		expect(again.user.id).toBe(u.id);
	});

	it("never links an existing account when the provider email is unverified", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { email: "luz@example.com" });
		await expectError(
			loginWithProvider(ctx, identity({ emailVerified: false })),
			"forbidden",
			"Tu correo no está verificado en Google",
		);
		expect(await links(ctx)).toHaveLength(0);
		expect(await ctx.db.select().from(sessions)).toHaveLength(0);
	});

	it("names GitHub in the unverified message", async () => {
		const ctx = await createTestCtx();
		await expectError(
			loginWithProvider(
				ctx,
				identity({ provider: "github", emailVerified: false }),
			),
			"forbidden",
			"verificado en GitHub",
		);
	});

	it("refuses to link a disabled account found by email", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { email: "luz@example.com", disabledAt: 5 });
		await expectError(loginWithProvider(ctx, identity()), "forbidden");
		expect(await links(ctx)).toHaveLength(0);
	});

	it("never re-links an identity linked to user A to user B", async () => {
		const ctx = await createTestCtx();
		const a = await seedUser(ctx, { email: "a@example.com" });
		await seedUser(ctx, { email: "luz@example.com" });
		await ctx.db.insert(oauthAccounts).values({
			provider: "google",
			providerUserId: "g-1",
			userId: a.id,
			createdAt: 1,
		});
		// same identity now claims B's email: still A
		const r = await loginWithProvider(
			ctx,
			identity({ email: "luz@example.com" }),
		);
		expect(r.user.id).toBe(a.id);
		expect(await links(ctx)).toHaveLength(1);
	});

	it("does not create accounts without an invitation", async () => {
		const ctx = await createTestCtx();
		await expectError(
			loginWithProvider(ctx, identity()),
			"forbidden",
			"Pide una invitación a quien administra tu Ocicat",
		);
		expect(await ctx.db.select().from(users)).toHaveLength(0);
	});

	it("creates the account from a valid link invitation, joining the workspace", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await ctx.db
			.update(users)
			.set({ locale: "es" })
			.where(eq(users.id, s.user.id));
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			role: "member",
			token: "tok",
		});
		const r = await loginWithProvider(
			ctx,
			identity({ inviteToken: "tok", avatarUrl: "https://img.test/a.png" }),
		);
		expect(r.user).toMatchObject({
			email: "luz@example.com",
			name: "Luz",
			locale: "en",
			avatarUrl: "https://img.test/a.png",
			isInstanceAdmin: false,
		});
		const [row] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, r.user.id));
		expect(row?.passwordHash).toBeNull();
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(
				and(
					eq(memberships.userId, r.user.id),
					eq(memberships.workspaceId, s.workspace.id),
				),
			);
		expect(m?.role).toBe("member");
		expect(await links(ctx)).toHaveLength(1);
		// link invitations stay reusable
		const [inv] = await ctx.db.select().from(invitations);
		expect(inv?.acceptedAt).toBeNull();
	});

	it("accepts an email invitation that matches the provider email and claims it", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		const inv = await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			email: "luz@example.com",
			token: "tok",
		});
		const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
		const [row] = await ctx.db
			.select()
			.from(invitations)
			.where(eq(invitations.id, inv.id));
		expect(row?.acceptedBy).toBe(r.user.id);
	});

	it("refuses an email invitation for another address and creates nothing", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			email: "another@example.com",
			token: "tok",
		});
		await expectError(
			loginWithProvider(ctx, identity({ inviteToken: "tok" })),
			"forbidden",
		);
		expect(await links(ctx)).toHaveLength(0);
		expect(await ctx.db.select().from(users)).toHaveLength(1);
	});

	it("rejects an unknown, revoked or expired invitation with expired", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "revoked",
			revokedAt: 1,
		});
		await expectError(
			loginWithProvider(ctx, identity({ inviteToken: "revoked" })),
			"expired",
		);
		await expectError(
			loginWithProvider(ctx, identity({ inviteToken: "nope" })),
			"expired",
		);
		expect(await links(ctx)).toHaveLength(0);
	});

	it("does not use an invitation when the provider email is unverified", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "tok",
		});
		await expectError(
			loginWithProvider(
				ctx,
				identity({ inviteToken: "tok", emailVerified: false }),
			),
			"forbidden",
		);
		expect(await ctx.db.select().from(users)).toHaveLength(1);
	});

	it("falls back to the email local part when the provider gives no name, and drops unsafe avatars", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "tok",
		});
		const r = await loginWithProvider(
			ctx,
			identity({
				name: "   ",
				inviteToken: "tok",
				avatarUrl: "javascript:alert(1)",
			}),
		);
		expect(r.user.name).toBe("luz");
		expect(r.user.avatarUrl).toBeNull();
	});

	it("truncates an over-long provider name", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "tok",
		});
		const r = await loginWithProvider(
			ctx,
			identity({ name: "x".repeat(200), inviteToken: "tok" }),
		);
		expect(r.user.name).toHaveLength(80);
	});

	it("is atomic: a non-unique failure after the user insert rolls everything back and is rethrown as is, without retry", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "tok",
		});
		let calls = 0;
		const broken = {
			...ctx,
			sha256: async (v: string) => {
				// 1st call hashes the invitation token; the session token hash fails
				if (++calls > 1) throw new Error("boom");
				return ctx.sha256(v);
			},
		};
		const err = await loginWithProvider(
			broken,
			identity({ inviteToken: "tok" }),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(err).toBeInstanceOf(Error);
		expect((err as Error).message).toBe("boom");
		expect(calls).toBe(2); // one attempt only: not a unique violation
		expect(await ctx.db.select().from(users)).toHaveLength(1);
		expect(await links(ctx)).toHaveLength(0);
	});

	it("validates its input", async () => {
		const ctx = await createTestCtx();
		for (const bad of [
			{ provider: "gitlab" },
			{ providerUserId: "" },
			{ email: "" },
		])
			await expectError(
				loginWithProvider(ctx, { ...identity(), ...bad } as never),
				"validation",
			);
	});

	it("drops an over-long avatarUrl instead of failing the sign-in", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "tok",
		});
		const r = await loginWithProvider(
			ctx,
			identity({
				inviteToken: "tok",
				avatarUrl: `https://img.test/${"a".repeat(3000)}`,
			}),
		);
		expect(r.user.avatarUrl).toBeNull();
	});

	it("a new account takes the locale of the screen it signed up from, not the inviter's", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		await ctx.db
			.update(users)
			.set({ locale: "es" })
			.where(eq(users.id, s.user.id));
		await seedInvitation(ctx, {
			workspaceId: s.workspace.id,
			createdBy: s.user.id,
			token: "tok",
		});
		const r = await loginWithProvider(
			ctx,
			identity({ inviteToken: "tok", locale: "en" }),
		);
		expect(r.user.locale).toBe("en");
		const other = await loginWithProvider(
			ctx,
			identity({
				providerUserId: "g-2",
				email: "another@example.com",
				inviteToken: "tok",
			}),
		);
		expect(other.user.locale).toBe("en");
	});

	describe("email never proven (open-link signup) is not trusted", () => {
		it("a reset requested before the eviction can no longer be used", async () => {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				token: "open",
			});
			const reg = await acceptInvitation(ctx, null, "open", {
				email: "luz@example.com",
				name: "Attacker",
				password: "attacker password 1",
			});
			const { url } = await createPasswordResetLink(
				ctx,
				{ kind: "user", userId: s.user.id, via: "web" },
				reg.user.id,
			);
			await loginWithProvider(ctx, identity());
			expect(
				await ctx.db
					.select()
					.from(passwordResets)
					.where(eq(passwordResets.userId, reg.user.id)),
			).toHaveLength(0);
			await expectError(
				confirmPasswordReset(ctx, {
					token: expectDefined(url.split("/reset/")[1]),
					password: "attacker password 2",
				}),
				"expired",
			);
			await expectError(
				login(ctx, {
					email: "luz@example.com",
					password: "attacker password 2",
				}),
				"unauthenticated",
			);
		});

		it("a provider login with that verified email evicts the password and old sessions", async () => {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				token: "open",
			});
			// attacker registers the victim's email through the open link
			const reg = await acceptInvitation(ctx, null, "open", {
				email: "luz@example.com",
				name: "Attacker",
				password: "attacker password 1",
			});
			const attackerSession = expectDefined(reg.sessionToken);
			expect(reg.user.emailVerified).toBe(false);
			expect(await resolveSession(ctx, attackerSession)).not.toBeNull();

			const r = await loginWithProvider(ctx, identity());
			expect(r.user.id).toBe(reg.user.id);
			expect(r.user.emailVerified).toBe(true);
			expect(await resolveSession(ctx, attackerSession)).toBeNull();
			await expectError(
				login(ctx, {
					email: "luz@example.com",
					password: "attacker password 1",
				}),
				"unauthenticated",
			);
			expect((await resolveSession(ctx, r.sessionToken))?.user.id).toBe(
				reg.user.id,
			);
			const [row] = await ctx.db
				.select()
				.from(users)
				.where(eq(users.id, reg.user.id));
			expect(row?.passwordHash).toBeNull();
		});

		it("the eviction also ends the earlier registrant's tokens, OAuth grants and pending codes", async () => {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				token: "open",
			});
			const reg = await acceptInvitation(ctx, null, "open", {
				email: "luz@example.com",
				name: "Attacker",
				password: "attacker password 1",
			});
			const made = await makeCredentials(ctx, reg.user.id, s.workspace.id);
			await loginWithProvider(ctx, identity());
			expect(await credentialsLeft(ctx, made)).toEqual([]);
		});

		it("a verified account (email-invitation signup) keeps password and sessions", async () => {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				email: "luz@example.com",
				token: "mail",
				// Mailed: only then does accepting it prove the address.
				emailedAt: ctx.now(),
			});
			const reg = await acceptInvitation(ctx, null, "mail", {
				name: "Luz",
				password: "luz password long",
			});
			expect(reg.user.emailVerified).toBe(true);
			const old = expectDefined(reg.sessionToken);
			const r = await loginWithProvider(ctx, identity());
			expect(r.user.id).toBe(reg.user.id);
			expect(await resolveSession(ctx, old)).not.toBeNull();
			const again = await login(ctx, {
				email: "luz@example.com",
				password: "luz password long",
			});
			expect(again.user.id).toBe(reg.user.id);
		});

		it("accounts created through a provider are verified", async () => {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				token: "tok",
			});
			const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
			expect(r.user.emailVerified).toBe(true);
		});

		it("setup's admin is verified; a mailed reset verifies, an admin-made link does not", async () => {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			expect(s.user.emailVerified).toBe(true);
			const u = await seedUser(ctx, {
				email: "p@example.com",
				passwordHash: "x",
			});
			const admin = { kind: "user", userId: s.user.id, via: "web" } as const;
			await seedMembership(ctx, { workspaceId: s.workspace.id, userId: u.id });
			const { url } = await createPasswordResetLink(ctx, admin, u.id);
			await confirmPasswordReset(ctx, {
				token: expectDefined(url.split("/reset/")[1]),
				password: "brand new password",
			});
			const [a] = await ctx.db.select().from(users).where(eq(users.id, u.id));
			expect(a?.emailVerifiedAt).toBeNull();

			await requestPasswordReset(ctx, { email: "p@example.com" });
			await waitForMail(ctx);
			await vi.waitFor(() => expect(ctx.sent.length).toBe(1));
			const mailed = ctx.sent[0]?.text.match(/\/reset\/([\w-]+)/)?.[1];
			await confirmPasswordReset(ctx, {
				token: expectDefined(mailed),
				password: "another new password",
			});
			const [b] = await ctx.db.select().from(users).where(eq(users.id, u.id));
			expect(b?.emailVerifiedAt).not.toBeNull();
		});
	});

	describe("pending invitation for an existing person", () => {
		async function world() {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			const u = await seedUser(ctx, { email: "luz@example.com" });
			return { ctx, s, u };
		}
		const membership = (ctx: TestCtx, wsId: string, userId: string) =>
			ctx.db
				.select()
				.from(memberships)
				.where(
					and(
						eq(memberships.workspaceId, wsId),
						eq(memberships.userId, userId),
					),
				);

		it("a linked user with a valid open-link invitation is sent to the invite page, not joined", async () => {
			const { ctx, s, u } = await world();
			await ctx.db.insert(oauthAccounts).values({
				provider: "google",
				providerUserId: "g-1",
				userId: u.id,
				createdAt: 1,
			});
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				role: "guest",
				token: "tok",
			});
			const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
			expect(r.invitation).toBe("not_applied");
			expect(await membership(ctx, s.workspace.id, u.id)).toHaveLength(0);
		});

		it("a user matched by verified email is sent to the invite page; the email invitation stays unclaimed", async () => {
			const { ctx, s, u } = await world();
			const inv = await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				email: "luz@example.com",
				token: "tok",
			});
			const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
			expect(r.user.id).toBe(u.id);
			expect(r.invitation).toBe("not_applied");
			expect(await membership(ctx, s.workspace.id, u.id)).toHaveLength(0);
			const [row] = await ctx.db
				.select()
				.from(invitations)
				.where(eq(invitations.id, inv.id));
			expect(row?.acceptedAt).toBeNull();
		});

		it("an invitation for another email: logged in, not a member, not_applied, nothing written", async () => {
			const { ctx, s, u } = await world();
			const inv = await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				email: "another@example.com",
				token: "tok",
			});
			const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
			expect(r.user.id).toBe(u.id);
			expect(r.invitation).toBe("not_applied");
			expect(await membership(ctx, s.workspace.id, u.id)).toHaveLength(0);
			const [row] = await ctx.db
				.select()
				.from(invitations)
				.where(eq(invitations.id, inv.id));
			expect(row?.acceptedAt).toBeNull();
		});

		it("an expired invitation: logged in, not_applied", async () => {
			const { ctx, s, u } = await world();
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				token: "tok",
				expiresAt: 1,
			});
			const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
			expect(r.invitation).toBe("not_applied");
			expect(await membership(ctx, s.workspace.id, u.id)).toHaveLength(0);
			expect(await links(ctx)).toHaveLength(1);
		});

		it("already a member: the role is unchanged and nothing is applied", async () => {
			const { ctx, s, u } = await world();
			await ctx.db.insert(memberships).values({
				workspaceId: s.workspace.id,
				userId: u.id,
				role: "admin",
				createdAt: 1,
			});
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				role: "guest",
				token: "tok",
			});
			const r = await loginWithProvider(ctx, identity({ inviteToken: "tok" }));
			expect(r.invitation).toBe("not_applied");
			expect((await membership(ctx, s.workspace.id, u.id))[0]?.role).toBe(
				"admin",
			);
		});

		it("reports none without a token and accepted for a new account", async () => {
			const { ctx, s } = await world();
			expect((await loginWithProvider(ctx, identity())).invitation).toBe(
				"none",
			);
			await seedInvitation(ctx, {
				workspaceId: s.workspace.id,
				createdBy: s.user.id,
				token: "tok",
			});
			const r = await loginWithProvider(
				ctx,
				identity({
					providerUserId: "g-9",
					email: "new@example.com",
					inviteToken: "tok",
				}),
			);
			expect(r.invitation).toBe("accepted");
		});
	});
});
