import { resolve } from "node:path";
import type { TrustProxy } from "./http/clientIp";

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

export type SmtpConfig = { url: string; from: string };
export type OAuthConfig = { clientId: string; clientSecret: string };

export type Config = {
	/** Public origin without trailing slash, e.g. `https://tablero.miempresa.com`. */
	publicUrl: string;
	port: number;
	/** Absolute directory holding `pulso.db` and `backups/`. */
	dataDir: string;
	smtp: SmtpConfig | null;
	google: OAuthConfig | null;
	github: OAuthConfig | null;
	/** Directory with the built web app, or `null` to serve the API only. */
	webDir: string | null;
	/**
	 * Honor `X-Forwarded-For` (its right-most hop) for the client IP: `true`
	 * always (PULSO_TRUST_PROXY=1), `false` never (0), `"auto"` (unset) only
	 * when the socket peer is loopback or a private address.
	 */
	trustProxy: TrustProxy;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
/** Whether `publicUrl` (an origin) points at this machine: development, not a deployment. */
export function isLocalOrigin(publicUrl: string): boolean {
	try {
		return LOCAL_HOSTS.has(new URL(publicUrl).hostname);
	} catch {
		return false;
	}
}

const EXAMPLE = "PULSO_PUBLIC_URL=https://tablero.miempresa.com";

function parsePublicUrl(raw: string | undefined): string {
	const value = raw?.trim();
	if (!value) {
		throw new ConfigError(
			`PULSO_PUBLIC_URL no está definida. Ejemplo: ${EXAMPLE}`,
		);
	}
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !/^https?:\/\//i.test(value)) {
		throw new ConfigError(
			`PULSO_PUBLIC_URL debe empezar por https:// (recibido «${value}»). Ejemplo: ${EXAMPLE}`,
		);
	}
	if (!/^https?:\/\//i.test(value)) {
		throw new ConfigError(
			`PULSO_PUBLIC_URL debe empezar por https:// (o http://). Prueba: PULSO_PUBLIC_URL=https://${value.replace(/\/+$/, "")}`,
		);
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new ConfigError(
			`PULSO_PUBLIC_URL no es una dirección válida. Ejemplo: ${EXAMPLE}`,
		);
	}
	if (url.username !== "" || url.password !== "") {
		throw new ConfigError(
			`PULSO_PUBLIC_URL no puede incluir usuario ni contraseña. Ejemplo: ${EXAMPLE}`,
		);
	}
	if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
		throw new ConfigError(
			`PULSO_PUBLIC_URL debe usar https:// (http solo se admite en localhost). Prueba: PULSO_PUBLIC_URL=https://${url.host}`,
		);
	}
	if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
		throw new ConfigError(
			`PULSO_PUBLIC_URL solo puede ser el dominio, sin ruta ni parámetros. Ejemplo: ${EXAMPLE}`,
		);
	}
	return url.origin;
}

function parsePort(raw: string | undefined): number {
	if (raw === undefined || raw.trim() === "") return 3000;
	const port = Number(raw);
	if (!/^\d+$/.test(raw.trim()) || port < 1 || port > 65535) {
		throw new ConfigError(
			`PORT debe ser un número entre 1 y 65535 (recibido «${raw}»). Ejemplo: PORT=3000`,
		);
	}
	return port;
}

function parseOAuth(
	env: NodeJS.ProcessEnv,
	prefix: "GOOGLE" | "GITHUB",
): OAuthConfig | null {
	const clientId = env[`PULSO_${prefix}_CLIENT_ID`]?.trim();
	const clientSecret = env[`PULSO_${prefix}_CLIENT_SECRET`]?.trim();
	if (!clientId || !clientSecret) return null;
	return { clientId, clientSecret };
}

function parseTrustProxy(raw: string | undefined): TrustProxy {
	const value = raw?.trim();
	if (!value) return "auto";
	if (value === "1") return true;
	if (value === "0") return false;
	throw new ConfigError(
		`PULSO_TRUST_PROXY debe ser 1 (confiar siempre) o 0 (nunca), o no definirla (automático); recibido «${value}». Ejemplo: PULSO_TRUST_PROXY=1`,
	);
}

/** Reads and validates the environment; throws a one-line `ConfigError`. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
	const publicUrl = parsePublicUrl(env.PULSO_PUBLIC_URL);
	const port = parsePort(env.PORT);

	const smtpUrl = env.PULSO_SMTP_URL?.trim();
	let smtp: SmtpConfig | null = null;
	if (smtpUrl) {
		const from = env.PULSO_MAIL_FROM?.trim();
		if (!from) {
			throw new ConfigError(
				"PULSO_MAIL_FROM es obligatoria cuando se define PULSO_SMTP_URL. Ejemplo: PULSO_MAIL_FROM=Pulso <no-reply@miempresa.com>",
			);
		}
		smtp = { url: smtpUrl, from };
	}

	const webDir = env.PULSO_WEB_DIR?.trim();
	return {
		publicUrl,
		port,
		dataDir: resolve(env.PULSO_DATA_DIR?.trim() || "./data"),
		smtp,
		google: parseOAuth(env, "GOOGLE"),
		github: parseOAuth(env, "GITHUB"),
		webDir: webDir ? resolve(webDir) : null,
		trustProxy: parseTrustProxy(env.PULSO_TRUST_PROXY),
	};
}
