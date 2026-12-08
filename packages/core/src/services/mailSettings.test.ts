import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor, MailEnv } from "../ctx";
import { instanceSettings } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { as, rejection } from "../testing/taskFixtures";
import {
	getSmtpSettings,
	sendTestMail,
	storedSmtpSettings,
	updateSmtpSettings,
} from "./mailSettings";

const SECRET = "una-clave-secreta";

const INPUT = {
	host: "smtp.miempresa.com",
	port: 587,
	security: "starttls",
	username: "pulso",
	password: SECRET,
	fromAddress: "no-reply@miempresa.com",
	fromName: "Pulso Acme",
} as const;

const ENV: MailEnv = {
	host: "mail.env.com",
	port: 465,
	security: "tls",
	username: "envuser",
	hasPassword: true,
	fromAddress: "no-reply@env.com",
	fromName: "Pulso",
};

async function boot(overrides: Parameters<typeof createTestCtx>[0] = {}) {
	const ctx = await createTestCtx(overrides);
	const { user } = await seedSetup(ctx);
	const admin = as(user.id);
	return { ctx, admin, adminId: user.id };
}

async function storedRaw(ctx: TestCtx): Promise<string | undefined> {
	const [row] = await ctx.db
		.select()
		.from(instanceSettings)
		.where(eq(instanceSettings.key, "smtp"));
	return row?.value;
}

const NONE = {
	source: "none",
	host: null,
	port: null,
	security: null,
	username: null,
	hasPassword: false,
	fromAddress: null,
	fromName: null,
};

afterEach(() => {
	vi.useRealTimers();
});

describe("SMTP settings: who may touch them", () => {
	it("only an instance admin; a member and a token (even the admin's) are forbidden", async () => {
		const { ctx, admin, adminId } = await boot();
		const bea = await seedUser(ctx, { email: "bea@x.com" });
		const [ws] = await ctx.db.query.workspaces.findMany();
		await seedMembership(ctx, {
			workspaceId: expectDefined(ws).id,
			userId: bea.id,
			role: "admin",
		});
		const token: Actor = {
			kind: "user",
			userId: adminId,
			via: "api",
			token: {
				id: "t1",
				workspaceId: expectDefined(ws).id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		for (const who of [as(bea.id), token]) {
			expect((await rejection(getSmtpSettings(ctx, who)))?.code).toBe(
				"forbidden",
			);
			expect((await rejection(updateSmtpSettings(ctx, who, INPUT)))?.code).toBe(
				"forbidden",
			);
			expect((await rejection(sendTestMail(ctx, who)))?.code).toBe("forbidden");
		}
		expect(await storedRaw(ctx)).toBeUndefined();
		expect(ctx.sent).toHaveLength(0);
		expect(await getSmtpSettings(ctx, admin)).toEqual(NONE);
	});
});

describe("updateSmtpSettings / getSmtpSettings", () => {
	it("saves, answers hasPassword and never the password; the database keeps it encrypted", async () => {
		const { ctx, admin } = await boot();
		const saved = await updateSmtpSettings(ctx, admin, INPUT);
		const expected = {
			source: "settings",
			host: "smtp.miempresa.com",
			port: 587,
			security: "starttls",
			username: "pulso",
			hasPassword: true,
			fromAddress: "no-reply@miempresa.com",
			fromName: "Pulso Acme",
		};
		expect(saved).toEqual(expected);
		expect(await getSmtpSettings(ctx, admin)).toEqual(expected);
		expect(JSON.stringify(saved)).not.toContain(SECRET);
		const raw = expectDefined(await storedRaw(ctx));
		expect(raw).not.toContain(SECRET);
		const stored = expectDefined(await storedSmtpSettings(ctx.db));
		expect(
			await ctx.secrets.decrypt(expectDefined(stored.settings.password)),
		).toBe(SECRET);
		expect(ctx.warnings.join("\n")).not.toContain(SECRET);
	});

	it("without `password` keeps the previous one; `null` removes it; a new one replaces it", async () => {
		const { ctx, admin } = await boot();
		await updateSmtpSettings(ctx, admin, INPUT);
		const { password: _, ...withoutPassword } = INPUT;
		const kept = await updateSmtpSettings(ctx, admin, {
			...withoutPassword,
			host: "smtp2.miempresa.com",
		});
		expect(kept).toMatchObject({
			host: "smtp2.miempresa.com",
			hasPassword: true,
		});
		const stored = expectDefined(await storedSmtpSettings(ctx.db));
		expect(
			await ctx.secrets.decrypt(expectDefined(stored.settings.password)),
		).toBe(SECRET);

		const replaced = await updateSmtpSettings(ctx, admin, {
			...INPUT,
			password: "otra-clave",
		});
		expect(replaced.hasPassword).toBe(true);
		const again = expectDefined(await storedSmtpSettings(ctx.db));
		expect(
			await ctx.secrets.decrypt(expectDefined(again.settings.password)),
		).toBe("otra-clave");

		const removed = await updateSmtpSettings(ctx, admin, {
			...INPUT,
			password: null,
			username: null,
		});
		expect(removed).toMatchObject({ hasPassword: false, username: null });
		expect(
			expectDefined(await storedSmtpSettings(ctx.db)).settings.password,
		).toBeNull();
	});

	it("each save changes the stored version, so a cached transport is replaced", async () => {
		const { ctx, admin } = await boot();
		expect(await storedSmtpSettings(ctx.db)).toBeNull();
		await updateSmtpSettings(ctx, admin, INPUT);
		const a = expectDefined(await storedSmtpSettings(ctx.db)).version;
		await updateSmtpSettings(ctx, admin, { ...INPUT, port: 2525 });
		const b = expectDefined(await storedSmtpSettings(ctx.db)).version;
		expect(b).not.toBe(a);
	});

	it("{ clear: true } removes the configuration", async () => {
		const { ctx, admin } = await boot();
		await updateSmtpSettings(ctx, admin, INPUT);
		expect(await updateSmtpSettings(ctx, admin, { clear: true })).toEqual(NONE);
		expect(await storedRaw(ctx)).toBeUndefined();
		expect(await storedSmtpSettings(ctx.db)).toBeNull();
	});

	it("refuses invalid values and says which field failed", async () => {
		const { ctx, admin } = await boot();
		const bad: [string, Record<string, unknown>][] = [
			["port", { ...INPUT, port: 0 }],
			["port", { ...INPUT, port: 65536 }],
			["port", { ...INPUT, port: 25.5 }],
			["security", { ...INPUT, security: "ssl" }],
			["fromAddress", { ...INPUT, fromAddress: "no es un correo" }],
			["host", { ...INPUT, host: "" }],
			["host", { ...INPUT, host: "smtp.x.com/ruta" }],
			["host", { ...INPUT, host: "u:p@smtp.x.com" }],
			["host", { ...INPUT, host: "smtp x.com" }],
			["fromName", { ...INPUT, fromName: "Pulso\r\nBcc: evil@x.com" }],
			["username", { ...INPUT, username: "a\nb" }],
		];
		for (const [field, input] of bad) {
			const err = await rejection(
				updateSmtpSettings(
					ctx,
					admin,
					input as unknown as Parameters<typeof updateSmtpSettings>[2],
				),
			);
			expect({ field, code: err?.code }).toEqual({ field, code: "validation" });
			expect(err?.details?.field).toBe(field);
		}
		expect(await storedRaw(ctx)).toBeUndefined();
	});
});

describe("SMTP configured by the environment", () => {
	it("the DTO says source env (without the password) and saving is a conflict", async () => {
		const { ctx, admin } = await boot({ mailEnv: ENV });
		const dto = await getSmtpSettings(ctx, admin);
		expect(dto).toEqual({
			source: "env",
			host: "mail.env.com",
			port: 465,
			security: "tls",
			username: "envuser",
			hasPassword: true,
			fromAddress: "no-reply@env.com",
			fromName: "Pulso",
		});
		for (const input of [INPUT, { clear: true } as const]) {
			const err = await rejection(updateSmtpSettings(ctx, admin, input));
			expect(err?.code).toBe("conflict");
		}
		expect(await storedRaw(ctx)).toBeUndefined();
	});

	it("the environment wins over saved settings", async () => {
		const { ctx, admin } = await boot();
		await updateSmtpSettings(ctx, admin, INPUT);
		ctx.mailEnv = ENV;
		expect((await getSmtpSettings(ctx, admin)).source).toBe("env");
	});
});

describe("sendTestMail", () => {
	it("sends a test mail to the admin's own address in their language", async () => {
		const { ctx, admin } = await boot();
		expect(await sendTestMail(ctx, admin)).toEqual({ ok: true });
		expect(ctx.sent).toHaveLength(1);
		const mail = expectDefined(ctx.sent[0]);
		expect(mail.to).toBe("ana@equipo.com");
		expect(mail.subject).toBe("Correo de prueba de Pulso");
		expect(mail.text).toContain("Enviado con Pulso");
	});

	it("a refusal of the mailer's own is told in the admin's language", async () => {
		const { ctx, admin } = await boot({
			mailer: {
				send: async () => {
					throw new PulsoError("conflict", {
						es: "No hay ningún servidor de correo configurado.",
						en: "No server",
					});
				},
				ready: async () => true,
			},
		});
		expect(await sendTestMail(ctx, admin)).toEqual({
			ok: false,
			error: "No hay ningún servidor de correo configurado.",
		});
	});

	it("without mail configured: not ok, nothing sent", async () => {
		const { ctx, admin } = await boot({
			mailer: { send: async () => {}, ready: async () => false },
		});
		const res = await sendTestMail(ctx, admin);
		expect(res.ok).toBe(false);
		const noMailer = await boot({ mailer: null });
		expect((await sendTestMail(noMailer.ctx, noMailer.admin)).ok).toBe(false);
	});

	it("a failure comes back as a short error without credentials", async () => {
		const { ctx, admin } = await boot({
			mailer: {
				send: async () => {
					throw new Error(
						`Invalid login for smtp://pulso:${SECRET}@smtp.x.com:587\r\n535 5.7.8 rejected`,
					);
				},
				ready: async () => true,
			},
		});
		const res = await sendTestMail(ctx, admin);
		expect(res.ok).toBe(false);
		if (res.ok) return;
		expect(res.error).not.toContain(SECRET);
		expect(res.error).not.toMatch(/[\r\n]/);
		expect(res.error).toContain("535");
		expect(res.error.length).toBeLessThanOrEqual(200);
	});

	it("gives up after 10 s instead of hanging", async () => {
		let reached = () => {};
		const sending = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const { ctx, admin } = await boot({
			mailer: {
				send: () => {
					reached();
					return new Promise(() => {});
				},
				ready: async () => true,
			},
		});
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const pending = sendTestMail(ctx, admin);
		await sending;
		await vi.advanceTimersByTimeAsync(9_999);
		let settled = false;
		void pending.then(() => {
			settled = true;
		});
		await Promise.resolve();
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		const res = await pending;
		expect(res.ok).toBe(false);
	});
});
