import { z } from "zod";
import { Email } from "./common";

/** How Ocicat talks to the SMTP server: TLS from the start, STARTTLS, or plain. */
export const SMTP_SECURITIES = ["tls", "starttls", "none"] as const;
export const SmtpSecurity = z.enum(SMTP_SECURITIES);
export type SmtpSecurity = z.infer<typeof SmtpSecurity>;

/**
 * The installation's outgoing mail as the admin sees it. `env` = set by
 * `OCICAT_SMTP_URL` (read only here; it wins), `settings` = saved from the
 * admin screen, `none` = no mail. The password is never part of it.
 */
export const SmtpSettingsDTO = z.object({
	source: z.enum(["env", "settings", "none"]),
	host: z.string().nullable(),
	port: z.number().int().nullable(),
	security: SmtpSecurity.nullable(),
	username: z.string().nullable(),
	hasPassword: z.boolean(),
	fromAddress: z.string().nullable(),
	fromName: z.string().nullable(),
});
export type SmtpSettingsDTO = z.infer<typeof SmtpSettingsDTO>;

const NO_LINE_BREAK = /^[^\r\n]*$/;
const oneLine = (max: number) =>
	z.string().trim().min(1).max(max).regex(NO_LINE_BREAK);

/** A host name, an IPv4 address or a bare IPv6 address: no scheme, port, path or credentials. */
const SmtpHost = z
	.string()
	.trim()
	.min(1)
	.max(253)
	.regex(
		/^(?:[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?|[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*)$/,
	);

/** Saves a configuration. `password` absent = keep the saved one; `null` = remove it. */
export const SaveSmtpSettingsInput = z.object({
	host: SmtpHost,
	port: z.number().int().min(1).max(65535),
	security: SmtpSecurity,
	username: oneLine(254).nullable().optional(),
	password: z.string().min(1).max(512).nullable().optional(),
	fromAddress: Email,
	fromName: oneLine(100).nullable().optional(),
});
export type SaveSmtpSettingsInput = z.infer<typeof SaveSmtpSettingsInput>;

/** Removes the configuration: the installation sends no mail (unless the environment sets it). */
export const ClearSmtpSettingsInput = z.object({ clear: z.literal(true) });
export type ClearSmtpSettingsInput = z.infer<typeof ClearSmtpSettingsInput>;

export const UpdateSmtpSettingsInput = z.union([
	ClearSmtpSettingsInput,
	SaveSmtpSettingsInput,
]);
export type UpdateSmtpSettingsInput = z.input<typeof UpdateSmtpSettingsInput>;

/** What the test mail did; `error` is short and carries no credentials. */
export const SmtpTestResult = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true) }),
	z.object({ ok: z.literal(false), error: z.string() }),
]);
export type SmtpTestResult = z.infer<typeof SmtpTestResult>;
