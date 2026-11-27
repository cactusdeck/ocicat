import { join, resolve } from "node:path";
import type { TrustProxy } from "./http/clientIp";

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

export type SmtpConfig = { url: string; from: string };
export type OAuthConfig = { clientId: string; clientSecret: string };

/** S3-compatible object storage for uploaded files (`PULSO_S3_*`). */
export type S3Config = {
	/** Origin of the service without trailing slash, e.g. `https://s3.eu-west-1.amazonaws.com`. */
	endpoint: string;
	bucket: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
	/** Always ends with `/` (no leading one), e.g. `pulso/`. */
	prefix: string;
	/** `https://host/bucket/key` (true) or `https://bucket.host/key` (false). */
	pathStyle: boolean;
};

/**
 * Where the data lives: the SQLite file (default) or a PostgreSQL server
 * (`PULSO_DATABASE_URL`). The URL carries the password: never log or echo it.
 */
export type DatabaseConfig =
	| { dialect: "sqlite"; path: string }
	| { dialect: "postgres"; url: string; pool: number };

export type Config = {
	/** Public origin without trailing slash, e.g. `https://tablero.miempresa.com`. */
	publicUrl: string;
	port: number;
	/** Absolute directory holding `pulso.db` (with SQLite), `secret.key`, `files/` and `backups/`. */
	dataDir: string;
	database: DatabaseConfig;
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
	/** Files in S3-compatible storage; `null` keeps them on disk under `dataDir/files`. */
	s3: S3Config | null;
	/** Running in the official image (`PULSO_IN_DOCKER=1`, set by its Dockerfile): messages add Docker hints. */
	inDocker: boolean;
	/** IANA zone whose calendar day is "today" for cycles (`PULSO_TIMEZONE`, default `UTC`). */
	timeZone: string;
	/** Free space an upload to disk must leave on the volume (`PULSO_MIN_FREE_MB`, default 512). */
	minFreeBytes: number;
	/** For tests only: how long a notice waits to be grouped (`PULSO_MAIL_DELAY_MS`, default 2 min). */
	mailDelayMs: number;
	/** For tests only: how often the mail job and the digest sweep run (`PULSO_MAIL_EVERY_MS`, default 30 s). */
	mailEveryMs: number;
	/**
	 * `PULSO_ADOPT_DATABASE=<installation id>`: the data directory passes to the
	 * database this boot opens, when the id is the one its refusal named (see
	 * `databaseMark.ts`); `null` when unset or empty.
	 */
	adoptDatabase: string | null;
	/**
	 * `PULSO_EXTENSION_DISABLED=1`: Pulso starts without loading the module it
	 * has on disk (nor activates one uploaded meanwhile); the license page says so.
	 */
	extensionDisabled: boolean;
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

function parseExtensionDisabled(raw: string | undefined): boolean {
	const value = raw?.trim();
	if (!value || value === "0") return false;
	if (value === "1") return true;
	throw new ConfigError(
		`PULSO_EXTENSION_DISABLED debe ser 1 (arrancar sin cargar el módulo) o 0, o no definirla; recibido «${value}». Ejemplo: PULSO_EXTENSION_DISABLED=1`,
	);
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

const DEFAULT_MIN_FREE_MB = 512;

function parseMinFreeBytes(raw: string | undefined): number {
	const value = raw?.trim();
	if (!value) return DEFAULT_MIN_FREE_MB * 1024 * 1024;
	if (!/^\d+$/.test(value))
		throw new ConfigError(
			`PULSO_MIN_FREE_MB debe ser un número entero de megabytes (recibido «${value}»). Ejemplo: PULSO_MIN_FREE_MB=${DEFAULT_MIN_FREE_MB}`,
		);
	return Number(value) * 1024 * 1024;
}

/** Defaults of the two test-only mail variables: core's `NOTICE_DELAY_MS` and `MAIL_EVERY_MS` (mailJobs.ts). */
const DEFAULT_MAIL_DELAY_MS = 120_000;
const DEFAULT_MAIL_EVERY_MS = 30_000;

/**
 * A whole number of milliseconds of at least `min` from a test-only variable
 * (`PULSO_MAIL_DELAY_MS`, `PULSO_MAIL_EVERY_MS`); `fallback` when unset.
 */
function parseMillis(
	name: string,
	raw: string | undefined,
	fallback: number,
	min: number,
): number {
	const value = raw?.trim();
	if (!value) return fallback;
	if (!/^\d+$/.test(value) || Number(value) < min)
		throw new ConfigError(
			`${name} debe ser un número entero de milisegundos, ${min} o más (recibido «${value}»); es solo para pruebas. Ejemplo: ${name}=${fallback}`,
		);
	return Number(value);
}

const S3_REQUIRED = [
	"PULSO_S3_ENDPOINT",
	"PULSO_S3_BUCKET",
	"PULSO_S3_ACCESS_KEY_ID",
	"PULSO_S3_SECRET_ACCESS_KEY",
] as const;

/**
 * Reads `PULSO_S3_*`. `null` when none is defined; a `ConfigError` naming the
 * missing variable when only some are. Needs nothing else from the
 * environment, so the CLI can use it without `PULSO_PUBLIC_URL`.
 */
export function parseS3Config(env: NodeJS.ProcessEnv): S3Config | null {
	const get = (name: string) => env[name]?.trim() || undefined;
	const anyDefined = Object.keys(env).some(
		(k) => k.startsWith("PULSO_S3_") && get(k) !== undefined,
	);
	if (!anyDefined) return null;
	for (const name of S3_REQUIRED) {
		if (get(name) === undefined)
			throw new ConfigError(
				`${name} es obligatoria cuando se define alguna variable PULSO_S3_*. Ejemplo: ${name}=${S3_EXAMPLES[name]}`,
			);
	}
	const raw = get("PULSO_S3_ENDPOINT") as string;
	const endpointExample =
		"PULSO_S3_ENDPOINT=https://s3.eu-west-1.amazonaws.com";
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new ConfigError(
			`PULSO_S3_ENDPOINT no es una dirección válida (debe empezar por https://). Ejemplo: ${endpointExample}`,
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new ConfigError(
			`PULSO_S3_ENDPOINT debe empezar por https:// (o http://). Ejemplo: ${endpointExample}`,
		);
	if (
		url.username !== "" ||
		url.password !== "" ||
		url.pathname !== "/" ||
		url.search !== "" ||
		url.hash !== ""
	)
		throw new ConfigError(
			`PULSO_S3_ENDPOINT solo puede ser el servidor, sin usuario, ruta ni parámetros. Ejemplo: ${endpointExample}`,
		);
	const style = get("PULSO_S3_PATH_STYLE");
	if (style !== undefined && style !== "1" && style !== "0")
		throw new ConfigError(
			`PULSO_S3_PATH_STYLE debe ser 1 (bucket en la ruta) o 0 (bucket en el host); recibido «${style}». Ejemplo: PULSO_S3_PATH_STYLE=1`,
		);
	const prefix = (get("PULSO_S3_PREFIX") ?? "pulso/")
		.replace(/^\/+/, "")
		.replace(/\/*$/, "/");
	if (
		prefix !== "/" &&
		prefix
			.slice(0, -1)
			.split("/")
			.some((seg) => seg === "" || seg === "." || seg === "..")
	)
		throw new ConfigError(
			"PULSO_S3_PREFIX no puede tener segmentos vacíos, «.» ni «..». Ejemplo: PULSO_S3_PREFIX=pulso/",
		);
	return {
		endpoint: url.origin,
		bucket: get("PULSO_S3_BUCKET") as string,
		region: get("PULSO_S3_REGION") ?? "auto",
		accessKeyId: get("PULSO_S3_ACCESS_KEY_ID") as string,
		secretAccessKey: get("PULSO_S3_SECRET_ACCESS_KEY") as string,
		prefix: prefix === "/" ? "" : prefix,
		// AWS wants the bucket in the host; MinIO, R2, B2, Spaces and Wasabi work with paths.
		pathStyle:
			style !== undefined
				? style === "1"
				: !(
						url.hostname === "amazonaws.com" ||
						url.hostname.endsWith(".amazonaws.com")
					),
	};
}

const S3_EXAMPLES: Record<(typeof S3_REQUIRED)[number], string> = {
	PULSO_S3_ENDPOINT: "https://s3.eu-west-1.amazonaws.com",
	PULSO_S3_BUCKET: "pulso-archivos",
	PULSO_S3_ACCESS_KEY_ID: "AKIA…",
	PULSO_S3_SECRET_ACCESS_KEY: "…",
};

/** `PULSO_TIMEZONE`: an IANA zone name (`UTC` when unset); the runtime itself says what it knows. */
function parseTimeZone(raw: string | undefined): string {
	const value = raw?.trim();
	if (!value) return "UTC";
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: value });
	} catch {
		throw new ConfigError(
			`PULSO_TIMEZONE no es una zona horaria válida: «${value}». Usa un nombre IANA. Ejemplo: PULSO_TIMEZONE=America/Guayaquil`,
		);
	}
	return value;
}

const DATABASE_EXAMPLE =
	"PULSO_DATABASE_URL=postgres://pulso:clave@db.miempresa.com:5432/pulso";
const DEFAULT_POOL = 10;

/**
 * `PULSO_DATABASE_URL` (unset or empty: SQLite in `<dataDir>/pulso.db`) and
 * `PULSO_DATABASE_POOL` (2–50, default 10). A bad URL is never repeated: it
 * carries the password.
 */
function parseDatabase(
	env: NodeJS.ProcessEnv,
	dataDir: string,
): DatabaseConfig {
	const pool = parsePool(env.PULSO_DATABASE_POOL);
	const url = env.PULSO_DATABASE_URL?.trim();
	if (!url) return { dialect: "sqlite", path: join(dataDir, "pulso.db") };
	if (!/^postgres(ql)?:\/\//i.test(url))
		throw new ConfigError(
			`PULSO_DATABASE_URL tiene que empezar por postgres:// o postgresql:// (para SQLite, no la definas). Ejemplo: ${DATABASE_EXAMPLE}`,
		);
	let hostname = "";
	try {
		hostname = new URL(url).hostname;
	} catch {
		// reported below, like a URL without a server
	}
	if (hostname === "")
		throw new ConfigError(
			`PULSO_DATABASE_URL no es una dirección válida: tiene que llevar el servidor (si la clave tiene @, /, : o #, escríbelos codificados, como %40). Ejemplo: ${DATABASE_EXAMPLE}`,
		);
	return { dialect: "postgres", url, pool };
}

function parsePool(raw: string | undefined): number {
	const value = raw?.trim();
	if (!value) return DEFAULT_POOL;
	const pool = Number(value);
	if (!/^\d+$/.test(value) || pool < 2 || pool > 50)
		throw new ConfigError(
			`PULSO_DATABASE_POOL debe ser un número entero entre 2 y 50 (recibido «${value}»). Ejemplo: PULSO_DATABASE_POOL=${DEFAULT_POOL}`,
		);
	return pool;
}

/** `smtp://` or `smtps://` with a host (credentials and port optional). */
function isSmtpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return (
			(url.protocol === "smtp:" || url.protocol === "smtps:") &&
			url.hostname !== ""
		);
	} catch {
		return false;
	}
}

/**
 * The image caps V8's old space with `NODE_OPTIONS=--max-old-space-size=512`;
 * a `NODE_OPTIONS` of one's own replaces it. One line for the log when that
 * left the cap out (never changes the value), `null` otherwise.
 */
export function heapCapWarning(env: NodeJS.ProcessEnv): string | null {
	const options = env.NODE_OPTIONS?.trim();
	if (!options || /--max[-_]old[-_]space[-_]size\b/.test(options)) return null;
	return "Aviso: NODE_OPTIONS no lleva --max-old-space-size, así que no rige el tope de memoria de JavaScript de la imagen (512 MB) y Pulso puede ocupar bastante más memoria; añade --max-old-space-size=512 a tu NODE_OPTIONS (docs/install/configuracion.md, sección NODE_OPTIONS).";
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
		if (!isSmtpUrl(smtpUrl)) {
			// Never repeat the value: it carries the password.
			throw new ConfigError(
				"PULSO_SMTP_URL no es válida: tiene que empezar por smtp:// o smtps:// y llevar el servidor. Ejemplo: PULSO_SMTP_URL=smtps://usuario:clave@smtp.miempresa.com:465",
			);
		}
		smtp = { url: smtpUrl, from };
	}

	const webDir = env.PULSO_WEB_DIR?.trim();
	const dataDir = parseDataDir(env);
	return {
		publicUrl,
		port,
		dataDir,
		database: parseDatabase(env, dataDir),
		smtp,
		google: parseOAuth(env, "GOOGLE"),
		github: parseOAuth(env, "GITHUB"),
		webDir: webDir ? resolve(webDir) : null,
		trustProxy: parseTrustProxy(env.PULSO_TRUST_PROXY),
		s3: parseS3Config(env),
		inDocker: env.PULSO_IN_DOCKER?.trim() === "1",
		adoptDatabase: env.PULSO_ADOPT_DATABASE?.trim() || null,
		extensionDisabled: parseExtensionDisabled(env.PULSO_EXTENSION_DISABLED),
		timeZone: parseTimeZone(env.PULSO_TIMEZONE),
		minFreeBytes: parseMinFreeBytes(env.PULSO_MIN_FREE_MB),
		mailDelayMs: parseMillis(
			"PULSO_MAIL_DELAY_MS",
			env.PULSO_MAIL_DELAY_MS,
			DEFAULT_MAIL_DELAY_MS,
			0,
		),
		mailEveryMs: parseMillis(
			"PULSO_MAIL_EVERY_MS",
			env.PULSO_MAIL_EVERY_MS,
			DEFAULT_MAIL_EVERY_MS,
			1000,
		),
	};
}

/**
 * What the `pulso` command line needs: where the data is, which database holds
 * the rest (SQLite in the data directory or PostgreSQL) and whether files are in S3.
 */
export type CliConfig = Pick<Config, "dataDir" | "s3" | "database">;

/** `PULSO_DATA_DIR` as an absolute path (default `./data`). */
export function parseDataDir(env: NodeJS.ProcessEnv): string {
	return resolve(env.PULSO_DATA_DIR?.trim() || "./data");
}

/**
 * The CLI's configuration: only `PULSO_DATA_DIR`, `PULSO_DATABASE_URL`,
 * `PULSO_DATABASE_POOL` and `PULSO_S3_*`, so it runs without
 * `PULSO_PUBLIC_URL` or anything else the server needs. It never connects
 * to the database.
 */
export function loadCliConfig(env: NodeJS.ProcessEnv): CliConfig {
	const dataDir = parseDataDir(env);
	return {
		dataDir,
		s3: parseS3Config(env),
		database: parseDatabase(env, dataDir),
	};
}
