import type { Mailer } from "@cactusdeck/pulso-core";
import { createTransport } from "nodemailer";
import type { SmtpConfig } from "../config";

const TIMEOUT_MS = 10_000;

type MailOptions = {
	from: string;
	to: string;
	subject: string;
	text: string;
	html: string;
	headers?: Record<string, string>;
};
/** The slice of a nodemailer transport the mailer needs (eases testing). */
export type MailTransport = {
	sendMail(options: MailOptions): Promise<unknown>;
};

// Header-injection guard: a line break in a header value would start a new header.
const oneLine = (value: string): string => value.replace(/[\r\n]/g, "");

export function createMailer(
	smtp: SmtpConfig,
	transport: MailTransport = createTransport({
		url: smtp.url,
		connectionTimeout: TIMEOUT_MS,
		greetingTimeout: TIMEOUT_MS,
		socketTimeout: TIMEOUT_MS,
	}),
): Mailer {
	return {
		async send(msg) {
			await transport.sendMail({
				from: smtp.from,
				to: oneLine(msg.to),
				subject: oneLine(msg.subject),
				text: msg.text,
				html: msg.html,
				...(msg.headers
					? {
							headers: Object.fromEntries(
								Object.entries(msg.headers).map(([k, v]) => [
									oneLine(k),
									oneLine(v),
								]),
							),
						}
					: {}),
			});
		},
		// Configured by the environment, which does not change while running.
		ready: async () => true,
	};
}
