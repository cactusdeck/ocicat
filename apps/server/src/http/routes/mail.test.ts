import type { SmtpSettingsDTO } from "@cactusdeck/pulso-shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMailer, type SmtpConnection } from "../../adapters/mailer";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type ErrorBody = {
	error: { code: string; message: string; details?: { field?: string } };
};

const PASSWORD = "clave-super-secreta";

const SETTINGS = {
	host: "smtp.miempresa.com",
	port: 587,
	security: "starttls",
	username: "u",
	password: PASSWORD,
	fromAddress: "no-reply@miempresa.com",
	fromName: "Pulso",
};

/** An app whose mailer is the server's real adapter over a fake transport. */
async function boot(configOverrides: Parameters<typeof makeTestApp>[0] = {}) {
	const t = await makeTestApp(configOverrides);
	const sent: { conn: SmtpConnection; to: string }[] = [];
	let failure: string | null = null;
	t.ctx.mailer = createMailer({
		env: t.config.smtp,
		db: t.ctx.db,
		secrets: t.ctx.secrets,
		transport: (conn) => ({
			sendMail: async (options) => {
				if (failure) throw new Error(failure);
				sent.push({ conn, to: options.to });
			},
		}),
	});
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string };
	}>("/setup", SETUP_BODY);
	return {
		t,
		ana,
		ws: setup.body.workspace,
		adminId: setup.body.user.id,
		sent,
		failWith: (m: string | null) => {
			failure = m;
		},
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("admin mail routes: who may call them", () => {
	it("401 without a session, 403 to a member and to a workspace admin", async () => {
		const { t, ws, adminId } = await boot();
		const bea = await t.addMember({
			workspace: ws.id,
			inviterId: adminId,
			email: "bea@example.com",
		});
		const wsAdmin = await t.addMember({
			workspace: ws.id,
			inviterId: adminId,
			email: "wsadmin@example.com",
			role: "admin",
		});
		const routes: [string, string, unknown?][] = [
			["GET", "/admin/mail"],
			["PUT", "/admin/mail", SETTINGS],
			["POST", "/admin/mail/test", {}],
		];
		for (const [m, path, body] of routes) {
			expect((await t.client().request(m, path, body)).status).toBe(401);
			expect((await bea.client.request(m, path, body)).status).toBe(403);
			expect((await wsAdmin.client.request(m, path, body)).status).toBe(403);
		}
	});
});

describe("GET/PUT /admin/mail", () => {
	it("saves the settings; the password never comes back; InstanceDTO.mail follows", async () => {
		const warn = vi.spyOn(console, "warn");
		const error = vi.spyOn(console, "error");
		const { t, ana } = await boot();
		expect((await ana.get<{ mail: boolean }>("/instance")).body.mail).toBe(
			false,
		);
		const empty = await ana.get<SmtpSettingsDTO>("/admin/mail");
		expect(empty.status).toBe(200);
		expect(empty.body).toMatchObject({ source: "none", hasPassword: false });

		const saved = await ana.put<SmtpSettingsDTO>("/admin/mail", SETTINGS);
		expect(saved.status).toBe(200);
		expect(saved.body).toMatchObject({
			source: "settings",
			host: "smtp.miempresa.com",
			hasPassword: true,
		});
		expect(saved.text).not.toContain(PASSWORD);
		expect((await ana.get<{ mail: boolean }>("/instance")).body.mail).toBe(
			true,
		);

		const { password: _, ...rest } = SETTINGS;
		const kept = await ana.put<SmtpSettingsDTO>("/admin/mail", {
			...rest,
			port: 2525,
		});
		expect(kept.body).toMatchObject({ port: 2525, hasPassword: true });
		const read = await ana.get<SmtpSettingsDTO>("/admin/mail");
		expect(read.text).not.toContain(PASSWORD);

		const cleared = await ana.put<SmtpSettingsDTO>("/admin/mail", {
			clear: true,
		});
		expect(cleared.body).toMatchObject({ source: "none" });
		expect((await ana.get<{ mail: boolean }>("/instance")).body.mail).toBe(
			false,
		);

		const logged = [...warn.mock.calls, ...error.mock.calls, t.ctx.warnings]
			.flat()
			.map(String)
			.join("\n");
		expect(logged).not.toContain(PASSWORD);
	});

	it("an invalid value is 422 with the field", async () => {
		const { ana } = await boot();
		const res = await ana.put<ErrorBody>("/admin/mail", {
			...SETTINGS,
			port: 70000,
		});
		expect(res.status).toBe(422);
		expect(res.body.error.details?.field).toBe("port");
	});

	it("with PULSO_SMTP_URL the environment rules: source env, no password, PUT is 409", async () => {
		const { ana } = await boot({
			smtp: {
				url: `smtps://envuser:${PASSWORD}@mail.env.com:465`,
				from: "Pulso <no-reply@env.com>",
			},
		});
		const res = await ana.get<SmtpSettingsDTO>("/admin/mail");
		expect(res.body).toEqual({
			source: "env",
			host: "mail.env.com",
			port: 465,
			security: "tls",
			username: "envuser",
			hasPassword: true,
			fromAddress: "no-reply@env.com",
			fromName: "Pulso",
		});
		expect(res.text).not.toContain(PASSWORD);
		const put = await ana.put<ErrorBody>("/admin/mail", SETTINGS);
		expect(put.status).toBe(409);
		expect(put.text).not.toContain(PASSWORD);
		expect((await ana.get<{ mail: boolean }>("/instance")).body.mail).toBe(
			true,
		);
	});
});

describe("POST /admin/mail/test", () => {
	it("sends to the admin's own address with the settings in force", async () => {
		const { ana, sent } = await boot();
		await ana.put("/admin/mail", SETTINGS);
		const res = await ana.post<{ ok: boolean }>("/admin/mail/test", {});
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ ok: true });
		expect(sent).toEqual([
			{
				conn: {
					host: "smtp.miempresa.com",
					port: 587,
					security: "starttls",
					username: "u",
					password: PASSWORD,
				},
				to: SETUP_BODY.email,
			},
		]);
	});

	it("works with the environment's configuration too", async () => {
		const { ana, sent } = await boot({
			smtp: { url: "smtp://mail.env.com:2525", from: "no-reply@env.com" },
		});
		const res = await ana.post<{ ok: boolean }>("/admin/mail/test", {});
		expect(res.body).toEqual({ ok: true });
		expect(sent[0]?.conn).toEqual({ url: "smtp://mail.env.com:2525" });
	});

	it("a failure is shown without the credentials", async () => {
		const { ana, failWith } = await boot();
		await ana.put("/admin/mail", SETTINGS);
		failWith(`Invalid login: u:${PASSWORD}`);
		const res = await ana.post<{ ok: boolean; error?: string }>(
			"/admin/mail/test",
			{},
		);
		expect(res.status).toBe(200);
		expect(res.body.ok).toBe(false);
		expect(res.body.error).toContain("Invalid login");
		expect(res.text).not.toContain(PASSWORD);
	});

	it("without mail configured: not ok", async () => {
		const { ana, sent } = await boot();
		const res = await ana.post<{ ok: boolean; error?: string }>(
			"/admin/mail/test",
			{},
		);
		expect(res.body.ok).toBe(false);
		expect(sent).toHaveLength(0);
	});

	it("5 tests per 15 minutes; the 6th is 429", async () => {
		const { t, ana } = await boot();
		await ana.put("/admin/mail", SETTINGS);
		for (let i = 0; i < 5; i++)
			expect((await ana.post("/admin/mail/test", {})).status).toBe(200);
		const res = await ana.post<ErrorBody>("/admin/mail/test", {});
		expect(res.status).toBe(429);
		expect(res.res.headers.get("retry-after")).toBeTruthy();
		t.clock.now += 15 * 60 * 1000;
		expect((await ana.post("/admin/mail/test", {})).status).toBe(200);
	});
});
