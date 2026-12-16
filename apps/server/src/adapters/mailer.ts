import {
	type Db,
	type MailEnv,
	type Mailer,
	type Secrets,
	storedSmtpSettings,
} from "@ocicat/core";
import { OcicatError, type SmtpSecurity } from "@ocicat/shared";
import { createTransport } from "nodemailer";
import type { SmtpConfig } from "../config";

const TIMEOUT_MS = 10_000;

type MailOptions = {
	from: string | { name: string; address: string };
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

/** Where to connect: `OCICAT_SMTP_URL` as is, or the settings saved from the admin screen. */
export type SmtpConnection =
	| { url: string }
	| {
			host: string;
			port: number;
			security: SmtpSecurity;
			username: string | null;
			password: string | null;
	  };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The security an `OCICAT_SMTP_URL` gets: `smtps:` is TLS; `smtp:` is STARTTLS,
 * required (a server that does not offer it is refused, never sent to in
 * clear), except for a server on this machine, which is sent to unencrypted.
 */
function urlSecurity(url: URL): SmtpSecurity {
	if (url.protocol === "smtps:") return "tls";
	return LOOPBACK_HOSTS.has(url.hostname) ? "none" : "starttls";
}

/** nodemailer's options for STARTTLS (required) and None (never upgraded). */
const tlsOptions = (security: SmtpSecurity) => ({
	...(security === "starttls" ? { requireTLS: true } : {}),
	...(security === "none" ? { ignoreTLS: true } : {}),
});

/**
 * nodemailer's options for a connection: 10 s to connect, to be greeted and
 * between bytes, so a dead or silent server never holds a request or a pass.
 */
export function transportOptions(conn: SmtpConnection) {
	const timeouts = {
		connectionTimeout: TIMEOUT_MS,
		greetingTimeout: TIMEOUT_MS,
		socketTimeout: TIMEOUT_MS,
	};
	if ("url" in conn) {
		// The URL itself gives nodemailer `secure` (smtps:), host, port and user.
		const security = urlSecurity(new URL(conn.url));
		return {
			url: conn.url,
			...(security === "tls" ? {} : tlsOptions(security)),
			...timeouts,
		};
	}
	return {
		host: conn.host,
		port: conn.port,
		secure: conn.security === "tls",
		...tlsOptions(conn.security),
		...(conn.username
			? { auth: { user: conn.username, pass: conn.password ?? "" } }
			: {}),
		...timeouts,
	};
}

const realTransport = (conn: SmtpConnection): MailTransport =>
	createTransport(transportOptions(conn));

// Header-injection guard: a line break in a header value would start a new header.
const oneLine = (value: string): string => value.replace(/[\r\n]/g, "");

const decode = (s: string): string => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};

/** The URL's user and password, decoded, or `null` when it has none / does not parse. */
function urlCredentials(url: string): {
	username: string | null;
	password: string | null;
	raw: string[];
} {
	try {
		const u = new URL(url);
		return {
			username: u.username ? decode(u.username) : null,
			password: u.password ? decode(u.password) : null,
			raw: [u.username, u.password],
		};
	} catch {
		return { username: null, password: null, raw: [] };
	}
}

/** Every form a credential may take in an error text: as is and URL-encoded. */
function secretForms(values: (string | null)[]): string[] {
	const forms = new Set<string>();
	for (const v of values) {
		if (!v) continue;
		forms.add(v);
		forms.add(encodeURIComponent(v));
	}
	// Longest first, so a credential inside another is not left half removed.
	return [...forms].sort((a, b) => b.length - a.length);
}

/** `text` with every credential form replaced by `***`. */
function withoutSecrets(text: string, secrets: string[]): string {
	let out = text;
	for (const s of secrets) out = out.split(s).join("***");
	return out;
}

/** `Name <address>` or a bare address, as `OCICAT_MAIL_FROM` is written. */
function parseFrom(from: string): { name: string | null; address: string } {
	const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
	if (!m) return { name: null, address: from.trim() };
	return { name: m[1]?.trim() || null, address: (m[2] ?? "").trim() };
}

/**
 * What `OCICAT_SMTP_URL` and `OCICAT_MAIL_FROM` configure, for the admin screen
 * (`ctx.mailEnv`): `smtps:` is TLS (465 by default), `smtp:` STARTTLS (587),
 * or None for a server on this machine (see `urlSecurity`). Never the
 * password, only whether there is one.
 */
export function mailEnvOf(smtp: SmtpConfig): MailEnv {
	const url = new URL(smtp.url);
	const security = urlSecurity(url);
	const tls = security === "tls";
	const { username, password } = urlCredentials(smtp.url);
	const from = parseFrom(smtp.from);
	return {
		host: url.hostname,
		port: url.port ? Number(url.port) : tls ? 465 : 587,
		security,
		username,
		hasPassword: password !== null,
		fromAddress: from.address,
		fromName: from.name,
	};
}

type Active = {
	version: string;
	transport: MailTransport;
	from: MailOptions["from"];
	secrets: string[];
};

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The server's one mailer, always present. With `OCICAT_SMTP_URL` it uses the
 * environment (which wins and never changes while running); otherwise it
 * reads the settings saved from the admin screen on every send and keeps the
 * transport for as long as their version does not change, so a new
 * configuration applies on the next send without a restart. Every error it
 * throws is a new `Error` whose text carries neither user nor password.
 */
export function createMailer(opts: {
	env: SmtpConfig | null;
	db: Db;
	secrets: Secrets;
	/** Builds the transport for a connection (tests inject fakes). */
	transport?: (conn: SmtpConnection) => MailTransport;
}): Mailer {
	const build = opts.transport ?? realTransport;
	let active: Active | null = null;

	async function current(): Promise<Active> {
		if (opts.env) {
			if (!active) {
				const creds = urlCredentials(opts.env.url);
				active = {
					version: "env",
					transport: build({ url: opts.env.url }),
					from: opts.env.from,
					secrets: secretForms([creds.password, creds.username, ...creds.raw]),
				};
			}
			return active;
		}
		const stored = await storedSmtpSettings(opts.db);
		if (!stored)
			throw new OcicatError("conflict", {
				es: "No hay ningún servidor de correo configurado.",
				en: "No mail server is configured.",
			});
		if (active?.version === stored.version) return active;
		const s = stored.settings;
		let password: string | null = null;
		if (s.password !== null) {
			try {
				password = await opts.secrets.decrypt(s.password);
			} catch {
				throw new OcicatError("conflict", {
					es: "No se pudo descifrar la contraseña SMTP guardada: vuelve a escribirla en Administración → Correo.",
					en: "The saved SMTP password could not be decrypted: type it again in Administration → Email.",
				});
			}
		}
		// A transport without a pool holds nothing between sends: the old one is just dropped.
		active = {
			version: stored.version,
			transport: build({
				host: s.host,
				port: s.port,
				security: s.security,
				username: s.username,
				password,
			}),
			from: s.fromName
				? { name: oneLine(s.fromName), address: oneLine(s.fromAddress) }
				: oneLine(s.fromAddress),
			secrets: secretForms([password, s.username]),
		};
		return active;
	}

	return {
		async send(msg) {
			const { transport, from, secrets } = await current();
			try {
				await transport.sendMail({
					from,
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
			} catch (e) {
				// A fresh error: nodemailer's own carries the server's reply and command.
				throw new Error(withoutSecrets(messageOf(e), secrets));
			}
		},
		async ready(db = opts.db) {
			if (opts.env) return true;
			return (await storedSmtpSettings(db)) !== null;
		},
	};
}
