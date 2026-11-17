import { createTransport } from "nodemailer";
import { describe, expect, it } from "vitest";
import { createMailer } from "./mailer";

const smtp = { url: "smtp://localhost:2525", from: "Pulso <no-reply@x.com>" };

describe("createMailer", () => {
	it("works with a real nodemailer transport", async () => {
		const mailer = createMailer(smtp, createTransport({ jsonTransport: true }));
		await expect(
			mailer.send({
				to: "ana@example.com",
				subject: "Hola",
				text: "t",
				html: "h",
			}),
		).resolves.toBeUndefined();
	});

	it("sends through the transport with the configured sender", async () => {
		const sent: unknown[] = [];
		const mailer = createMailer(smtp, {
			sendMail: async (options) => {
				sent.push(options);
			},
		});
		await mailer.send({
			to: "ana@example.com",
			subject: "Hola",
			text: "texto",
			html: "<p>texto</p>",
		});
		expect(sent).toEqual([
			{
				from: smtp.from,
				to: "ana@example.com",
				subject: "Hola",
				text: "texto",
				html: "<p>texto</p>",
			},
		]);
	});

	it("strips CR/LF from subject and recipient (header injection)", async () => {
		const sent: { to: string; subject: string }[] = [];
		const mailer = createMailer(smtp, {
			sendMail: async (options) => {
				sent.push(options);
			},
		});
		await mailer.send({
			to: "ana@example.com\r\nBcc: evil@example.com",
			subject: "Hola\r\nBcc: evil@example.com\nX: y",
			text: "t",
			html: "h",
		});
		expect(sent[0]?.to).toBe("ana@example.comBcc: evil@example.com");
		expect(sent[0]?.subject).toBe("HolaBcc: evil@example.comX: y");
		expect(`${sent[0]?.to}${sent[0]?.subject}`).not.toMatch(/[\r\n]/);
	});

	it("is ready: the configuration comes from the environment", async () => {
		const mailer = createMailer(smtp, { sendMail: async () => {} });
		expect(await mailer.ready()).toBe(true);
	});

	it("passes extra headers, each on one line", async () => {
		const sent: { headers?: Record<string, string> }[] = [];
		const mailer = createMailer(smtp, {
			sendMail: async (options) => {
				sent.push(options);
			},
		});
		await mailer.send({
			to: "ana@example.com",
			subject: "s",
			text: "t",
			html: "h",
			headers: {
				"List-Unsubscribe": "<https://pulso.test/u/t>\r\nBcc: evil@example.com",
				"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
			},
		});
		expect(sent[0]?.headers).toEqual({
			"List-Unsubscribe": "<https://pulso.test/u/t>Bcc: evil@example.com",
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		});
	});

	it("propagates transport failures", async () => {
		const mailer = createMailer(smtp, {
			sendMail: async () => {
				throw new Error("smtp down");
			},
		});
		await expect(
			mailer.send({ to: "a@b.c", subject: "s", text: "t", html: "h" }),
		).rejects.toThrow("smtp down");
	});
});
