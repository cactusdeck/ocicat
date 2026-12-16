import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { memberships, passwordResets, users } from "../db/schema";
import {
	credentialsLeft,
	makeCredentials,
} from "../testing/credentialFixtures";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
	waitForMail,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { createUserResetLink, setInstanceAdmin } from "./admin";
import { login, resolveSession } from "./auth";
import { setUserDisabled } from "./members";
import {
	confirmPasswordReset,
	createMemberPasswordResetLink,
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
		await waitForMail(ctx);
		expect(ctx.sent).toHaveLength(1);
		expect(ctx.sent[0]).toMatchObject({
			to: input.email,
			subject: "Cambia tu contraseña de Ocicat",
		});
		expect(expectDefined(ctx.sent[0]).text).toContain(
			"https://ocicat.test/reset/",
		);
	});

	it("the mail is the installation's branded layout, with the link as its button", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		await requestPasswordReset(ctx, { email: input.email });
		await waitForMail(ctx);
		const mail = expectDefined(ctx.sent[0]);
		const link = sentLink(ctx, 0);
		expect(link).toMatch(/^https:\/\/ocicat\.test\/reset\/[\w-]+$/);
		expect(mail.html).toContain(`href="${link}"`);
		expect(mail.html).toContain("Ocicat");
		expect(mail.html).toContain("Enviado con Ocicat");
		expect(mail.text).toContain("Enviado con Ocicat");
	});

	it("writes in English for English users", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { email: "en@x.com", locale: "en" });
		await requestPasswordReset(ctx, { email: "en@x.com" });
		await waitForMail(ctx);
		expect(expectDefined(ctx.sent[0]).subject).toBe(
			"Reset your Ocicat password",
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

	it("issues nothing when the mailer has no configuration in force", async () => {
		const sent: unknown[] = [];
		const ctx = await createTestCtx({
			mailer: {
				send: async (msg) => {
					sent.push(msg);
				},
				ready: async () => false,
			},
		});
		await seedUser(ctx, { email: "a@x.com" });
		await requestPasswordReset(ctx, { email: "a@x.com" });
		await new Promise((r) => setTimeout(r, 20));
		expect(sent).toHaveLength(0);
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
				ready: async () => true,
			},
		});
		await seedUser(failing, { email: "a@x.com" });
		await expect(
			requestPasswordReset(failing, { email: "a@x.com" }),
		).resolves.toBeUndefined();
	});

	it("resolves even if the mailer never answers or throws synchronously", async () => {
		const hanging = await createTestCtx({
			mailer: { send: () => new Promise(() => {}), ready: async () => true },
		});
		await seedUser(hanging, { email: "a@x.com" });
		await expect(
			requestPasswordReset(hanging, { email: "a@x.com" }),
		).resolves.toBeUndefined();
		const throwing = await createTestCtx({
			mailer: {
				send: () => {
					throw new Error("sync");
				},
				ready: async () => true,
			},
		});
		await seedUser(throwing, { email: "a@x.com" });
		await expect(
			requestPasswordReset(throwing, { email: "a@x.com" }),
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
		await waitForMail(ctx);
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
			text: { es: "Este enlace ya no sirve. Pide uno nuevo." },
		});
	});

	it("also ends every personal token, OAuth grant and pending code of the person", async () => {
		const { ctx, token, user, workspace } = await flow();
		const made = await makeCredentials(ctx, user.id, workspace.id);
		await confirmPasswordReset(ctx, { token, password: PW });
		expect(await credentialsLeft(ctx, made)).toEqual([]);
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
		await waitForMail(ctx, 2);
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
	const web = (id: string) =>
		({ kind: "user", userId: id, via: "web" }) as const;

	async function world() {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const other = await seedWorkspace(ctx);
		const wsAdmin = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: wsAdmin.id,
			role: "admin",
		});
		return { ctx, ws, other, wsAdmin };
	}

	it("lets an instance admin generate a working link", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const target = await seedUser(ctx, {
			email: "t@x.com",
			passwordHash: "test-hash:oldoldoldold",
		});
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		const { url } = await createPasswordResetLink(ctx, me.actor, target.id);
		expect(url).toMatch(/^https:\/\/ocicat\.test\/reset\/.+/);
		await confirmPasswordReset(ctx, { token: tokenFrom(url), password: PW });
		await login(ctx, { email: "t@x.com", password: PW }, {});
	});

	it("lets an instance admin reset another instance admin", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const other = await seedUser(ctx, { isInstanceAdmin: true });
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		await expect(
			createPasswordResetLink(ctx, me.actor, other.id),
		).resolves.toHaveProperty("url");
	});

	it("lets a workspace admin reset a plain member or guest living only in their workspaces", async () => {
		const { ctx, ws, wsAdmin } = await world();
		const member = await seedUser(ctx);
		const guest = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: member.id });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		for (const t of [member, guest])
			await expect(
				createPasswordResetLink(ctx, web(wsAdmin.id), t.id),
			).resolves.toHaveProperty("url");
	});

	it("forbids a workspace admin from resetting instance admins, multi-workspace people, fellow admins and the unaffiliated", async () => {
		const { ctx, ws, other, wsAdmin } = await world();
		const instanceAdmin = await seedUser(ctx, { isInstanceAdmin: true });
		await seedMembership(ctx, { workspaceId: ws.id, userId: instanceAdmin.id });
		const traveller = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: traveller.id });
		await seedMembership(ctx, { workspaceId: other.id, userId: traveller.id });
		const fellow = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: fellow.id,
			role: "admin",
		});
		const loner = await seedUser(ctx);
		for (const t of [instanceAdmin, traveller, fellow, loner]) {
			await expect(
				createPasswordResetLink(ctx, web(wsAdmin.id), t.id),
			).rejects.toMatchObject({
				code: "forbidden",
				text: {
					es: "Solo quien administra la instalación puede crear este enlace",
				},
			});
		}
		expect(await ctx.db.select().from(passwordResets)).toHaveLength(0);
	});

	it("rejects resetting yourself", async () => {
		const { ctx, wsAdmin } = await world();
		await expect(
			createPasswordResetLink(ctx, web(wsAdmin.id), wsAdmin.id),
		).rejects.toMatchObject({
			code: "validation",
			details: { field: "userId" },
		});
	});

	it("answers forbidden, not not_found, to actors who administer nothing", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const member = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: member.id });
		for (const id of ["ghost", member.id]) {
			await expect(
				createPasswordResetLink(ctx, web(member.id), id),
			).rejects.toMatchObject({
				code: "forbidden",
			});
		}
	});

	it("reports unknown users to admins and rejects agents", async () => {
		const { ctx, ws, wsAdmin } = await world();
		await expect(
			createPasswordResetLink(ctx, web(wsAdmin.id), "ghost"),
		).rejects.toMatchObject({
			code: "not_found",
		});
		const bot = await seedUser(ctx, { kind: "agent", email: null });
		await seedMembership(ctx, { workspaceId: ws.id, userId: bot.id });
		await expect(
			createPasswordResetLink(ctx, web(wsAdmin.id), bot.id),
		).rejects.toMatchObject({
			code: "validation",
		});
	});
});

describe("createMemberPasswordResetLink", () => {
	const web = (id: string) =>
		({ kind: "user", userId: id, via: "web" }) as const;

	async function world() {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const other = await seedWorkspace(ctx);
		const wsAdmin = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: wsAdmin.id,
			role: "admin",
		});
		const member = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: member.id });
		const elsewhere = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: other.id,
			userId: elsewhere.id,
		});
		return { ctx, ws, other, wsAdmin, member, elsewhere };
	}

	it("returns a link for a member of that workspace", async () => {
		const { ctx, ws, wsAdmin, member } = await world();
		const { url } = await createMemberPasswordResetLink(
			ctx,
			web(wsAdmin.id),
			ws.slug,
			member.id,
		);
		expect(url).toMatch(/^https:\/\/ocicat\.test\/reset\/.+/);
	});

	it("is not_found when the target is not a member of that workspace", async () => {
		const { ctx, ws, wsAdmin, elsewhere } = await world();
		await expect(
			createMemberPasswordResetLink(ctx, web(wsAdmin.id), ws.id, elsewhere.id),
		).rejects.toMatchObject({
			code: "not_found",
			text: { es: "Esa persona no pertenece a este espacio" },
		});
	});

	it("is not_found for an unknown workspace or one the actor cannot see", async () => {
		const { ctx, other, wsAdmin, elsewhere } = await world();
		await expect(
			createMemberPasswordResetLink(ctx, web(wsAdmin.id), "nope", elsewhere.id),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			createMemberPasswordResetLink(
				ctx,
				web(wsAdmin.id),
				other.id,
				elsewhere.id,
			),
		).rejects.toMatchObject({ code: "not_found" });
	});
});

describe("requestPasswordReset timing", () => {
	it("answers without waiting for the reset to be issued or mailed", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		const realSha = ctx.sha256;
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		ctx.sha256 = async (s) => {
			await held;
			return realSha(s);
		};
		const outcome = await Promise.race([
			requestPasswordReset(ctx, { email: input.email }).then(() => "answered"),
			new Promise((r) => setTimeout(() => r("waited"), 200)),
		]);
		expect(outcome).toBe("answered");
		release();
		await vi.waitFor(() => expect(ctx.sent).toHaveLength(1));
	});
});

describe("createPasswordResetLink permission is re-checked when issuing", () => {
	it("a workspace admin demoted while the link is prepared gets nothing", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		const ws = s.workspace.id;
		const wsAdmin = await seedUser(ctx, { email: "wa@x.com" });
		await seedMembership(ctx, {
			workspaceId: ws,
			userId: wsAdmin.id,
			role: "admin",
		});
		const target = await seedUser(ctx, { email: "t@x.com" });
		await seedMembership(ctx, { workspaceId: ws, userId: target.id });
		const realSha = ctx.sha256;
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let reached: () => void = () => {};
		const atHashing = new Promise<void>((r) => {
			reached = r;
		});
		ctx.sha256 = async (v) => {
			reached();
			await held;
			return realSha(v);
		};
		const settled = createPasswordResetLink(
			ctx,
			{ kind: "user", userId: wsAdmin.id, via: "web" },
			target.id,
		).then(
			() => null,
			(e: unknown) => e,
		);
		await atHashing;
		await ctx.db
			.update(memberships)
			.set({ role: "member" })
			.where(eq(memberships.userId, wsAdmin.id));
		release();
		expect(await settled).toMatchObject({ code: "forbidden" });
		expect(await ctx.db.select().from(passwordResets)).toHaveLength(0);
	});
});

describe("a link an admin created is only as good as their right to create it now", () => {
	const web = (id: string) =>
		({ kind: "user", userId: id, via: "web" }) as const;

	async function wsAdminLink() {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		const ws = s.workspace.id;
		const wsAdmin = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws,
			userId: wsAdmin.id,
			role: "admin",
		});
		const target = await seedUser(ctx, { email: "t@x.com" });
		await seedMembership(ctx, { workspaceId: ws, userId: target.id });
		const { url } = await createPasswordResetLink(
			ctx,
			web(wsAdmin.id),
			target.id,
		);
		return { ctx, s, ws, wsAdmin, target, token: tokenFrom(url) };
	}

	it("still works while nothing changed", async () => {
		const { ctx, token } = await wsAdminLink();
		await confirmPasswordReset(ctx, { token, password: PW });
		await login(ctx, { email: "t@x.com", password: PW }, {});
	});

	it("dies when its person joins another workspace, becomes an admin or administers the installation", async () => {
		for (const change of ["joins", "admin", "instance"] as const) {
			const { ctx, target, ws, token } = await wsAdminLink();
			if (change === "joins") {
				const other = await seedWorkspace(ctx);
				await seedMembership(ctx, { workspaceId: other.id, userId: target.id });
			} else if (change === "admin")
				await ctx.db
					.update(memberships)
					.set({ role: "admin" })
					.where(eq(memberships.workspaceId, ws));
			else
				await ctx.db
					.update(users)
					.set({ isInstanceAdmin: true })
					.where(eq(users.id, target.id));
			await expect(
				confirmPasswordReset(ctx, { token, password: PW }),
			).rejects.toMatchObject({ code: "expired" });
			await expect(
				login(ctx, { email: "t@x.com", password: PW }, {}),
			).rejects.toMatchObject({ code: "unauthenticated" });
		}
	});

	it("dies when the admin who created it is demoted or disabled", async () => {
		for (const change of ["demoted", "disabled"] as const) {
			const ctx = await createTestCtx();
			const s = await seedSetup(ctx);
			const issuer = await seedUser(ctx, { isInstanceAdmin: true });
			const other = await seedUser(ctx, {
				email: "b@x.com",
				isInstanceAdmin: true,
			});
			const { url } = await createUserResetLink(ctx, web(issuer.id), other.id);
			if (change === "demoted")
				await setInstanceAdmin(ctx, web(s.user.id), issuer.id, {
					isInstanceAdmin: false,
				});
			else await setUserDisabled(ctx, web(s.user.id), issuer.id, true);
			expect(
				await ctx.db
					.select()
					.from(passwordResets)
					.where(eq(passwordResets.userId, other.id)),
			).toEqual([]);
			await expect(
				confirmPasswordReset(ctx, { token: tokenFrom(url), password: PW }),
			).rejects.toMatchObject({ code: "expired" });
		}
	});

	it("dies when the admin who created it recovers their own account", async () => {
		const ctx = await createTestCtx();
		const s = await seedSetup(ctx);
		const other = await seedUser(ctx, { isInstanceAdmin: true });
		const { url } = await createUserResetLink(ctx, web(s.user.id), other.id);
		await requestPasswordReset(ctx, { email: s.input.email });
		await waitForMail(ctx);
		await confirmPasswordReset(ctx, {
			token: tokenFrom(sentLink(ctx, 0)),
			password: PW,
		});
		await expect(
			confirmPasswordReset(ctx, { token: tokenFrom(url), password: PW }),
		).rejects.toMatchObject({ code: "expired" });
	});

	it("once refused, stays dead even if the reason goes away", async () => {
		const { ctx, wsAdmin, token } = await wsAdminLink();
		const demote = (role: "member" | "admin") =>
			ctx.db
				.update(memberships)
				.set({ role })
				.where(eq(memberships.userId, wsAdmin.id));
		await demote("member");
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({ code: "expired" });
		await demote("admin");
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({ code: "expired" });
		await expect(
			login(ctx, { email: "t@x.com", password: PW }, {}),
		).rejects.toMatchObject({ code: "unauthenticated" });
	});

	it("is checked when used, even if the change never went through a service", async () => {
		const { ctx, wsAdmin, token } = await wsAdminLink();
		await ctx.db
			.update(memberships)
			.set({ role: "member" })
			.where(eq(memberships.userId, wsAdmin.id));
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({ code: "expired" });
	});

	it("a link without its creator (made before they were recorded) no longer works", async () => {
		const { ctx, token } = await wsAdminLink();
		await ctx.db.update(passwordResets).set({ createdBy: null });
		await expect(
			confirmPasswordReset(ctx, { token, password: PW }),
		).rejects.toMatchObject({ code: "expired" });
	});
});
