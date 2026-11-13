import { describe, expect, it } from "vitest";
import { passwordResets } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { login, resolveSession } from "./auth";
import {
	confirmPasswordReset,
	createPasswordResetLink,
	requestPasswordReset,
} from "./passwordReset";

const tokenFrom = (url: string) =>
	expectDefined(url.split("/reset/")[1], "reset token");
const sentLink = (ctx: TestCtx, i: number) =>
	expectDefined(expectDefined(ctx.sent[i]).text.match(/https:\/\/\S+/))[0];
const PW = "a brand new password";

describe("requestPasswordReset", () => {
	it("sends a Spanish mail with the link to a real person", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		await requestPasswordReset(ctx, { email: input.email.toUpperCase() });
		expect(ctx.sent).toHaveLength(1);
		expect(ctx.sent[0]).toMatchObject({
			to: input.email,
			subject: "Cambia tu contraseña de Pulso",
		});
		expect(expectDefined(ctx.sent[0]).text).toContain(
			"https://pulso.test/reset/",
		);
	});

	it("writes in English for English users", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { email: "en@x.com", locale: "en" });
		await requestPasswordReset(ctx, { email: "en@x.com" });
		expect(expectDefined(ctx.sent[0]).subject).toBe(
			"Reset your Pulso password",
		);
	});

	it("resolves silently and sends nothing for unknown, agent or disabled accounts", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { email: "bot@x.com", kind: "agent" });
		await seedUser(ctx, { email: "off@x.com", disabledAt: 1 });
		for (const email of ["nobody@x.com", "bot@x.com", "off@x.com"]) {
			await expect(
				requestPasswordReset(ctx, { email }),
			).resolves.toBeUndefined();
		}
		expect(ctx.sent).toHaveLength(0);
		expect(await ctx.db.select().from(passwordResets)).toHaveLength(0);
	});

	it("resolves without a mailer and when the mailer fails", async () => {
		const noMail = await createTestCtx({ mailer: null });
		await seedUser(noMail, { email: "a@x.com" });
		await expect(
			requestPasswordReset(noMail, { email: "a@x.com" }),
		).resolves.toBeUndefined();

		const failing = await createTestCtx({
			mailer: {
				send: async () => {
					throw new Error("smtp down");
				},
			},
		});
		await seedUser(failing, { email: "a@x.com" });
		await expect(
			requestPasswordReset(failing, { email: "a@x.com" }),
		).resolves.toBeUndefined();
	});

	it("still rejects invalid input", async () => {
		const ctx = await createTestCtx();
		await expect(
			requestPasswordReset(ctx, { email: "not-an-email" }),
		).rejects.toMatchObject({
			code: "validation",
		});
	});
});

describe("confirmPasswordReset", () => {
	async function flow() {
		const ctx = await createTestCtx();
		const setupRes = await seedSetup(ctx);
		await requestPasswordReset(ctx, { email: setupRes.input.email });
		const token = tokenFrom(sentLink(ctx, 0));
		return { ctx, token, ...setupRes };
	}

	it("sets the password, is single use and closes every session", async () => {
		const { ctx, token, input, sessionToken } = await flow();
		await confirmPasswordReset(ctx, { token, password: PW });
		expect(await resolveSession(ctx, sessionToken)).toBeNull();
		await login(ctx, { email: input.email, password: PW }, {});
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({
			code: "expired",
			message: "Este enlace ya no sirve. Pide uno nuevo.",
		});
	});

	it("stores only the hash of the token", async () => {
		const { ctx, token } = await flow();
		const [row] = await ctx.db.select().from(passwordResets);
		expect(expectDefined(row).tokenHash).toBe(await ctx.sha256(token));
	});

	it("expires after 1 hour", async () => {
		const { ctx, token } = await flow();
		ctx.advance(61 * 60_000);
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({
			code: "expired",
		});
	});

	it("rejects invented tokens and leaves the password alone", async () => {
		const { ctx, input } = await flow();
		await expect(
			confirmPasswordReset(ctx, { token: "invented", password: PW }),
		).rejects.toMatchObject({ code: "expired" });
		await login(ctx, { email: input.email, password: input.password }, {});
	});

	it("a newer request invalidates the previous link", async () => {
		const { ctx, token, input } = await flow();
		await requestPasswordReset(ctx, { email: input.email });
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({
			code: "expired",
		});
		const newer = tokenFrom(sentLink(ctx, 1));
		await confirmPasswordReset(ctx, { token: newer, password: PW });
	});
});

describe("createPasswordResetLink", () => {
	it("lets an instance admin generate a working link", async () => {
		const ctx = await createTestCtx();
		const { user: admin, sessionToken } = await seedSetup(ctx);
		const target = await seedUser(ctx, {
			email: "t@x.com",
			passwordHash: "test-hash:oldoldoldold",
		});
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		const { url } = await createPasswordResetLink(ctx, me.actor, target.id);
		expect(url).toMatch(/^https:\/\/pulso\.test\/reset\/.+/);
		await confirmPasswordReset(ctx, { token: tokenFrom(url), password: PW });
		await login(ctx, { email: "t@x.com", password: PW }, {});
		expect(admin.id).not.toBe(target.id);
	});

	it("lets a workspace admin do it only for members of their workspace", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const other = await seedWorkspace(ctx);
		const wsAdmin = await seedUser(ctx);
		const inside = await seedUser(ctx);
		const outside = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: wsAdmin.id,
			role: "admin",
		});
		await seedMembership(ctx, { workspaceId: ws.id, userId: inside.id });
		await seedMembership(ctx, { workspaceId: other.id, userId: outside.id });
		const actor = { kind: "user", userId: wsAdmin.id, via: "web" } as const;
		await expect(
			createPasswordResetLink(ctx, actor, inside.id),
		).resolves.toHaveProperty("url");
		await expect(
			createPasswordResetLink(ctx, actor, outside.id),
		).rejects.toMatchObject({
			code: "forbidden",
		});
	});

	it("rejects plain members, unknown users and agents", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const member = await seedUser(ctx);
		const peer = await seedUser(ctx);
		const bot = await seedUser(ctx, { kind: "agent", email: null });
		await seedMembership(ctx, { workspaceId: ws.id, userId: member.id });
		await seedMembership(ctx, { workspaceId: ws.id, userId: peer.id });
		const actor = { kind: "user", userId: member.id, via: "web" } as const;
		await expect(
			createPasswordResetLink(ctx, actor, peer.id),
		).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(
			createPasswordResetLink(ctx, actor, "ghost"),
		).rejects.toMatchObject({
			code: "not_found",
		});
		const { sessionToken } = await seedSetup(ctx);
		const admin = expectDefined(await resolveSession(ctx, sessionToken));
		await expect(
			createPasswordResetLink(ctx, admin.actor, bot.id),
		).rejects.toMatchObject({
			code: "validation",
		});
	});
});
