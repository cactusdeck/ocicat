import { type Actor, setup, updateSmtpSettings } from "@ocicat/core";
import { createTestCtx } from "@ocicat/core/testing";
import { createTransport } from "nodemailer";
import { describe, expect, it } from "vitest";
import {
	createMailer,
	type MailTransport,
	mailEnvOf,
	type SmtpConnection,
	transportOptions,
} from "./mailer";

const smtp = { url: "smtp://localhost:2525", from: "Ocicat <no-reply@x.com>" };
const msg = { to: "ana@example.com", subject: "Hello", text: "t", html: "h" };

/** An environment-configured mailer over a fresh test database. */
async function envMailer(
	transport: MailTransport,
	env: { url: string; from: string } = smtp,
) {
	const ctx = await createTestCtx();
	return createMailer({
		env,
		db: ctx.db,
		secrets: ctx.secrets,
		transport: () => transport,
	});
}

describe("createMailer, configured by the environment", () => {
	it("works with a real nodemailer transport", async () => {
		const mailer = await envMailer(createTransport({ jsonTransport: true }));
		await expect(mailer.send(msg)).resolves.toBeUndefined();
	});

	it("sends through the transport with the configured sender", async () => {
		const sent: unknown[] = [];
		const mailer = await envMailer({
			sendMail: async (options) => {
				sent.push(options);
			},
		});
		await mailer.send({
			to: "ana@example.com",
			subject: "Hello",
			text: "text",
			html: "<p>text</p>",
		});
		expect(sent).toEqual([
			{
				from: smtp.from,
				to: "ana@example.com",
				subject: "Hello",
				text: "text",
				html: "<p>text</p>",
			},
		]);
	});

	it("strips CR/LF from subject and recipient (header injection)", async () => {
		const sent: { to: string; subject: string }[] = [];
		const mailer = await envMailer({
			sendMail: async (options) => {
				sent.push(options);
			},
		});
		await mailer.send({
			to: "ana@example.com\r\nBcc: evil@example.com",
			subject: "Hello\r\nBcc: evil@example.com\nX: y",
			text: "t",
			html: "h",
		});
		expect(sent[0]?.to).toBe("ana@example.comBcc: evil@example.com");
		expect(sent[0]?.subject).toBe("HelloBcc: evil@example.comX: y");
		expect(`${sent[0]?.to}${sent[0]?.subject}`).not.toMatch(/[\r\n]/);
	});

	it("is ready: the environment does not change while running", async () => {
		const mailer = await envMailer({ sendMail: async () => {} });
		expect(await mailer.ready()).toBe(true);
	});

	it("passes extra headers, each on one line", async () => {
		const sent: { headers?: Record<string, string> }[] = [];
		const mailer = await envMailer({
			sendMail: async (options) => {
				sent.push(options);
			},
		});
		await mailer.send({
			...msg,
			headers: {
				"List-Unsubscribe":
					"<https://ocicat.test/u/t>\r\nBcc: evil@example.com",
				"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
			},
		});
		expect(sent[0]?.headers).toEqual({
			"List-Unsubscribe": "<https://ocicat.test/u/t>Bcc: evil@example.com",
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		});
	});

	it("propagates transport failures", async () => {
		const mailer = await envMailer({
			sendMail: async () => {
				throw new Error("smtp down");
			},
		});
		await expect(mailer.send(msg)).rejects.toThrow("smtp down");
	});

	it("removes the URL's user and password (plain and URL-encoded) from a failure", async () => {
		const mailer = await envMailer(
			{
				sendMail: async () => {
					throw Object.assign(
						new Error(
							"Invalid login: ocicatuser:p@ss/w0rd (p%40ss%2Fw0rd) for ocicatuser",
						),
						{ response: "535 p@ss/w0rd" },
					);
				},
			},
			{
				url: "smtps://ocicatuser:p%40ss%2Fw0rd@mail.x.com",
				from: "no-reply@x.com",
			},
		);
		const err = (await mailer.send(msg).catch((e: unknown) => e)) as Error;
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toContain("Invalid login");
		for (const secret of ["p@ss/w0rd", "p%40ss%2Fw0rd", "ocicatuser"])
			expect(JSON.stringify({ ...err, m: err.message })).not.toContain(secret);
	});
});

async function settingsMailer() {
	const ctx = await createTestCtx();
	const { user } = await setup(ctx, {
		instanceName: "Acme",
		workspaceName: "Team",
		name: "Ana",
		email: "ana@x.com",
		password: "a long password",
	});
	const admin: Actor = { kind: "user", userId: user.id, via: "web" };
	const built: SmtpConnection[] = [];
	const sent: { conn: SmtpConnection; from: unknown; to: string }[] = [];
	let fail: string | null = null;
	const mailer = createMailer({
		env: null,
		db: ctx.db,
		secrets: ctx.secrets,
		transport: (conn) => {
			built.push(conn);
			return {
				sendMail: async (options) => {
					if (fail) throw new Error(fail);
					sent.push({ conn, from: options.from, to: options.to });
				},
			};
		},
	});
	const save = (input: Parameters<typeof updateSmtpSettings>[2]) =>
		updateSmtpSettings(ctx, admin, input);
	return {
		ctx,
		mailer,
		built,
		sent,
		save,
		failWith: (m: string) => {
			fail = m;
		},
	};
}

const SETTINGS = {
	host: "smtp.a.com",
	port: 587,
	security: "starttls",
	username: "u",
	password: "secret",
	fromAddress: "no-reply@a.com",
	fromName: "Ocicat A",
} as const;

describe("createMailer, configured from the admin screen", () => {
	it("without saved settings it is not ready and refuses to send", async () => {
		const { mailer, built } = await settingsMailer();
		expect(await mailer.ready()).toBe(false);
		await expect(mailer.send(msg)).rejects.toThrow();
		expect(built).toHaveLength(0);
	});

	it("uses the saved settings, with the password decrypted, and the sender's name", async () => {
		const { mailer, built, sent, save } = await settingsMailer();
		await save(SETTINGS);
		expect(await mailer.ready()).toBe(true);
		await mailer.send(msg);
		expect(built).toEqual([
			{
				host: "smtp.a.com",
				port: 587,
				security: "starttls",
				username: "u",
				password: "secret",
			},
		]);
		expect(sent[0]?.from).toEqual({
			name: "Ocicat A",
			address: "no-reply@a.com",
		});
	});

	it("a change is used on the next send, without a restart; the same version reuses the transport", async () => {
		const { mailer, built, sent, save } = await settingsMailer();
		await save(SETTINGS);
		await mailer.send(msg);
		await mailer.send(msg);
		expect(built).toHaveLength(1);
		await save({ ...SETTINGS, host: "smtp.b.com", fromName: null });
		await mailer.send(msg);
		expect(built).toHaveLength(2);
		expect(sent.map((s) => ("host" in s.conn ? s.conn.host : null))).toEqual([
			"smtp.a.com",
			"smtp.a.com",
			"smtp.b.com",
		]);
		expect(sent[2]?.from).toBe("no-reply@a.com");
		await save({ clear: true });
		expect(await mailer.ready()).toBe(false);
		await expect(mailer.send(msg)).rejects.toThrow();
	});

	it("a failure that repeats the credentials comes back without them", async () => {
		const { mailer, save, failWith } = await settingsMailer();
		await save(SETTINGS);
		failWith("Invalid login: u:secret");
		const err = (await mailer.send(msg).catch((e: unknown) => e)) as Error;
		expect(err.message).toContain("Invalid login");
		expect(err.message).not.toContain("secret");
	});
});

describe("transportOptions", () => {
	it("gives up after 10 s at every step", () => {
		for (const conn of [
			{ url: "smtp://localhost:2525" },
			{
				host: "h",
				port: 25,
				security: "none",
				username: null,
				password: null,
			},
		] as SmtpConnection[])
			expect(transportOptions(conn)).toMatchObject({
				connectionTimeout: 10_000,
				greetingTimeout: 10_000,
				socketTimeout: 10_000,
			});
	});

	it("maps the security to nodemailer and sends credentials only with a user", () => {
		const base = { host: "h", port: 1, username: null, password: null };
		expect(transportOptions({ ...base, security: "tls" })).toMatchObject({
			host: "h",
			port: 1,
			secure: true,
		});
		expect(transportOptions({ ...base, security: "starttls" })).toMatchObject({
			secure: false,
			requireTLS: true,
		});
		expect(transportOptions({ ...base, security: "none" })).toMatchObject({
			secure: false,
			ignoreTLS: true,
		});
		expect(transportOptions({ ...base, security: "tls" })).not.toHaveProperty(
			"auth",
		);
		expect(
			transportOptions({
				...base,
				security: "tls",
				username: "u",
				password: "p",
			}),
		).toMatchObject({ auth: { user: "u", pass: "p" } });
		expect(transportOptions({ url: "smtps://u:p@h:465" })).toMatchObject({
			url: "smtps://u:p@h:465",
		});
	});

	it("an smtp:// OCICAT_SMTP_URL requires STARTTLS, except on this machine", () => {
		expect(
			transportOptions({ url: "smtp://u:p@mail.x.com:587" }),
		).toMatchObject({ url: "smtp://u:p@mail.x.com:587", requireTLS: true });
		expect(
			transportOptions({ url: "smtp://u:p@mail.x.com:587" }),
		).not.toHaveProperty("ignoreTLS");
		for (const url of [
			"smtp://localhost:1025",
			"smtp://127.0.0.1:1025",
			"smtp://[::1]:1025",
		]) {
			const options = transportOptions({ url });
			expect(options).toMatchObject({ url, ignoreTLS: true });
			expect(options).not.toHaveProperty("requireTLS");
		}
		expect(transportOptions({ url: "smtps://u:p@h:465" })).not.toHaveProperty(
			"requireTLS",
		);
	});
});

describe("mailEnvOf", () => {
	it("describes OCICAT_SMTP_URL and OCICAT_MAIL_FROM without the password", () => {
		const env = mailEnvOf({
			url: "smtps://ocicat%40x.com:s3cr3t@mail.x.com",
			from: "Ocicat Acme <no-reply@x.com>",
		});
		expect(env).toEqual({
			host: "mail.x.com",
			port: 465,
			security: "tls",
			username: "ocicat@x.com",
			hasPassword: true,
			fromAddress: "no-reply@x.com",
			fromName: "Ocicat Acme",
		});
		expect(JSON.stringify(env)).not.toContain("s3cr3t");
		expect(
			mailEnvOf({ url: "smtp://mail.x.com:2525", from: "no-reply@x.com" }),
		).toEqual({
			host: "mail.x.com",
			port: 2525,
			security: "starttls",
			username: null,
			hasPassword: false,
			fromAddress: "no-reply@x.com",
			fromName: null,
		});
		expect(
			mailEnvOf({ url: "smtp://mail.x.com", from: '"Team" <a@x.com>' }),
		).toMatchObject({ port: 587, fromName: "Team", fromAddress: "a@x.com" });
	});

	it("says None for an smtp:// server on this machine, which is sent to unencrypted", () => {
		expect(
			mailEnvOf({ url: "smtp://localhost:1025", from: "no-reply@x.com" }),
		).toMatchObject({ host: "localhost", port: 1025, security: "none" });
	});
});
