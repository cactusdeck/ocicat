import type { PulsoError } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { emailVerifications, users } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { getMe } from "./auth";
import {
	confirmEmailVerification,
	EMAIL_VERIFICATION_TTL_MS,
	requestEmailVerification,
} from "./emailVerification";
import { purgeExpired } from "./maintenance";

const userActor = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
});

/** The token of the i-th mail's link (never printed). */
const sentToken = (ctx: TestCtx, i: number): string => {
	const mail = expectDefined(ctx.sent[i], `mail ${i}`);
	const m = mail.text.match(/https:\/\/pulso\.test\/verify-email\/([\w-]+)/);
	return expectDefined(m?.[1], "verification token");
};

async function errorOf(p: Promise<unknown>) {
	return p.then(
		() => null,
		(e: unknown) => e as PulsoError,
	);
}

async function unverified(ctx: TestCtx, overrides = {}) {
	const user = await seedUser(ctx, {
		email: "bea@y.co",
		name: "Bea",
		locale: "es",
		emailVerifiedAt: null,
		...overrides,
	});
	return { user, actor: userActor(user.id) };
}

const GENERIC = "El enlace no es válido o venció";

describe("EMAIL_VERIFICATION_TTL_MS", () => {
	it("is 24 hours", () => {
		expect(EMAIL_VERIFICATION_TTL_MS).toBe(24 * 60 * 60 * 1000);
	});
});

describe("requestEmailVerification", () => {
	it("mails the person a link to PULSO_PUBLIC_URL/verify-email/<token>, in Spanish", async () => {
		const ctx = await createTestCtx();
		const { actor } = await unverified(ctx);
		expect(await requestEmailVerification(ctx, actor)).toEqual({ sent: true });
		expect(ctx.sent).toHaveLength(1);
		const mail = expectDefined(ctx.sent[0]);
		expect(mail.to).toBe("bea@y.co");
		expect(mail.subject).toBe("Confirma tu correo en Pulso");
		expect(mail.text).toContain("Hola Bea,");
		expect(mail.text).toContain("vence en 24 horas");
		const link = expectDefined(
			mail.text.match(/https:\/\/pulso\.test\/verify-email\/[\w-]+/),
		)[0];
		expect(mail.html).toContain(`href="${link}"`);
		expect(mail.html).toContain("Enviado con Pulso");
	});

	it("writes in English for English users", async () => {
		const ctx = await createTestCtx();
		const { actor } = await unverified(ctx, { locale: "en" });
		await requestEmailVerification(ctx, actor);
		const mail = expectDefined(ctx.sent[0]);
		expect(mail.subject).toBe("Confirm your email on Pulso");
		expect(mail.text).toContain("Hi Bea,");
		expect(mail.text).toContain("Sent with Pulso");
	});

	it("stores only the hash of the token, valid for 24 hours", async () => {
		const ctx = await createTestCtx();
		const { user, actor } = await unverified(ctx);
		await requestEmailVerification(ctx, actor);
		const token = sentToken(ctx, 0);
		const rows = await ctx.db.select().from(emailVerifications);
		expect(rows).toHaveLength(1);
		const [row] = rows;
		expect(row?.userId).toBe(user.id);
		expect(row?.email).toBe("bea@y.co");
		expect(row?.tokenHash).toBe(await ctx.sha256(token));
		expect(row?.expiresAt).toBe(ctx.now() + EMAIL_VERIFICATION_TTL_MS);
		expect(JSON.stringify(rows)).not.toContain(token);
	});

	it("asking again invalidates the earlier link", async () => {
		const ctx = await createTestCtx();
		const { actor } = await unverified(ctx);
		await requestEmailVerification(ctx, actor);
		await requestEmailVerification(ctx, actor);
		const first = sentToken(ctx, 0);
		const second = sentToken(ctx, 1);
		expect(first).not.toBe(second);
		expect(await ctx.db.select().from(emailVerifications)).toHaveLength(1);
		const err = await errorOf(confirmEmailVerification(ctx, first));
		expect(err?.text?.es).toBe(GENERIC);
		await confirmEmailVerification(ctx, second);
	});

	it("an already verified email: sent false, no mail, no link", async () => {
		const ctx = await createTestCtx();
		const { actor } = await unverified(ctx, { emailVerifiedAt: 5 });
		expect(await requestEmailVerification(ctx, actor)).toEqual({
			sent: false,
		});
		expect(ctx.sent).toHaveLength(0);
		expect(await ctx.db.select().from(emailVerifications)).toHaveLength(0);
	});

	it("without mail (no mailer, or no configuration in force): sent false, no link", async () => {
		const none = await createTestCtx({ mailer: null });
		const a = await unverified(none);
		expect(await requestEmailVerification(none, a.actor)).toEqual({
			sent: false,
		});
		expect(await none.db.select().from(emailVerifications)).toHaveLength(0);

		const sent: unknown[] = [];
		const off = await createTestCtx({
			mailer: {
				send: async (msg) => {
					sent.push(msg);
				},
				ready: async () => false,
			},
		});
		const b = await unverified(off);
		expect(await requestEmailVerification(off, b.actor)).toEqual({
			sent: false,
		});
		expect(sent).toHaveLength(0);
		expect(await off.db.select().from(emailVerifications)).toHaveLength(0);
	});

	it("a mail that fails says sent false and never throws", async () => {
		const ctx = await createTestCtx({
			mailer: {
				send: async () => {
					throw new Error("smtp://u:secreta@smtp.x.com down");
				},
				ready: async () => true,
			},
		});
		const { actor } = await unverified(ctx);
		expect(await requestEmailVerification(ctx, actor)).toEqual({
			sent: false,
		});
	});

	it("a token is refused (forbidden), whatever its scope", async () => {
		const ctx = await createTestCtx();
		const { user } = await unverified(ctx);
		const ws = await seedWorkspace(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: user.id });
		const tokenActor: Actor = {
			kind: "user",
			userId: user.id,
			via: "api",
			token: {
				id: "tok",
				workspaceId: ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		const err = await errorOf(requestEmailVerification(ctx, tokenActor));
		expect(err?.code).toBe("forbidden");
		expect(ctx.sent).toHaveLength(0);
	});

	it("a disabled person is unauthenticated", async () => {
		const ctx = await createTestCtx();
		const { actor } = await unverified(ctx, { disabledAt: 1 });
		const err = await errorOf(requestEmailVerification(ctx, actor));
		expect(err?.code).toBe("unauthenticated");
	});
});

describe("confirmEmailVerification", () => {
	it("marks the email verified (/auth/me says so) and tells the person's tabs, once per workspace", async () => {
		const ctx = await createTestCtx();
		const { user, actor } = await unverified(ctx);
		const w1 = await seedWorkspace(ctx);
		const w2 = await seedWorkspace(ctx);
		await seedMembership(ctx, { workspaceId: w1.id, userId: user.id });
		await seedMembership(ctx, { workspaceId: w2.id, userId: user.id });
		expect((await getMe(ctx, actor)).user.emailVerified).toBe(false);
		await requestEmailVerification(ctx, actor);
		ctx.published.length = 0;

		expect(await confirmEmailVerification(ctx, sentToken(ctx, 0))).toEqual({
			ok: true,
		});
		expect((await getMe(ctx, actor)).user.emailVerified).toBe(true);
		const [row] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, user.id));
		expect(row?.emailVerifiedAt).toBe(ctx.now());
		expect(
			ctx.published
				.map((p) => ({ ...p.event, to: p.to }))
				.sort((a, b) =>
					"workspaceId" in a && "workspaceId" in b
						? a.workspaceId.localeCompare(b.workspaceId)
						: 0,
				),
		).toEqual(
			[w1.id, w2.id].sort().map((workspaceId) => ({
				type: "me",
				workspaceId,
				at: ctx.now(),
				to: user.id,
			})),
		);
	});

	it("a used token, an expired one and an invented one get the same generic error", async () => {
		const ctx = await createTestCtx();
		const a = await unverified(ctx);
		await requestEmailVerification(ctx, a.actor);
		const used = sentToken(ctx, 0);
		await confirmEmailVerification(ctx, used);
		const usedErr = await errorOf(confirmEmailVerification(ctx, used));

		const b = await unverified(ctx, { email: "cris@y.co" });
		await requestEmailVerification(ctx, b.actor);
		const late = sentToken(ctx, 1);
		ctx.advance(EMAIL_VERIFICATION_TTL_MS);
		const lateErr = await errorOf(confirmEmailVerification(ctx, late));

		const inventedErr = await errorOf(
			confirmEmailVerification(ctx, "no-existe-este-token"),
		);
		for (const err of [usedErr, lateErr, inventedErr]) {
			expect(err?.code).toBe("expired");
			expect(err?.text?.es).toBe(GENERIC);
		}
		const [cris] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, b.user.id));
		expect(cris?.emailVerifiedAt).toBeNull();
	});

	it("an empty or absurdly long token is the same generic error", async () => {
		const ctx = await createTestCtx();
		for (const token of ["", "x".repeat(600)]) {
			const err = await errorOf(confirmEmailVerification(ctx, token));
			expect(err?.code).toBe("expired");
			expect(err?.text?.es).toBe(GENERIC);
		}
	});

	it("a disabled person's link does not verify", async () => {
		const ctx = await createTestCtx();
		const { user, actor } = await unverified(ctx);
		await requestEmailVerification(ctx, actor);
		await ctx.db
			.update(users)
			.set({ disabledAt: ctx.now() })
			.where(eq(users.id, user.id));
		const err = await errorOf(confirmEmailVerification(ctx, sentToken(ctx, 0)));
		expect(err?.text?.es).toBe(GENERIC);
	});

	it("a link sent to an address the account no longer has does not verify the new one", async () => {
		const ctx = await createTestCtx();
		const { user, actor } = await unverified(ctx);
		await requestEmailVerification(ctx, actor);
		await ctx.db
			.update(users)
			.set({ email: "otra@y.co" })
			.where(eq(users.id, user.id));
		const err = await errorOf(confirmEmailVerification(ctx, sentToken(ctx, 0)));
		expect(err?.text?.es).toBe(GENERIC);
	});
});

describe("purgeExpired and verification links", () => {
	it("removes expired and used links, keeps live ones", async () => {
		const ctx = await createTestCtx();
		const a = await unverified(ctx);
		const b = await unverified(ctx, { email: "cris@y.co" });
		const c = await unverified(ctx, { email: "dani@y.co" });
		await requestEmailVerification(ctx, a.actor);
		await confirmEmailVerification(ctx, sentToken(ctx, 0));
		await requestEmailVerification(ctx, b.actor);
		ctx.advance(EMAIL_VERIFICATION_TTL_MS + 1);
		await requestEmailVerification(ctx, c.actor);
		const r = await purgeExpired(ctx);
		expect(r.emailVerifications).toBe(2);
		const left = await ctx.db.select().from(emailVerifications);
		expect(left.map((v) => v.userId)).toEqual([c.user.id]);
	});
});
