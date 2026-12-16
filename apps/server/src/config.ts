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

/** S3-compatible object storage for uploaded files (`OCICAT_S3_*`). */
export type S3Config = {
	/** Origin of the service without trailing slash, e.g. `https://s3.eu-west-1.amazonaws.com`. */
	endpoint: string;
	bucket: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
	/** Always ends with `/` (no leading one), e.g. `ocicat/`. */
	prefix: string;
	/** `https://host/bucket/key` (true) or `https://bucket.host/key` (false). */
	pathStyle: boolean;
};

/**
 * Where the data lives: the SQLite file (default) or a PostgreSQL server
 * (`OCICAT_DATABASE_URL`). The URL carries the password: never log or echo it.
 */
export type DatabaseConfig =
	| { dialect: "sqlite"; path: string }
	| { dialect: "postgres"; url: string; pool: number };

export type Config = {
	/** Public origin without trailing slash, e.g. `https://boards.example.com`. */
	publicUrl: string;
	port: number;
	/** Absolute directory holding `ocicat.db` (with SQLite), `secret.key`, `files/` and `backups/`. */
	dataDir: string;
	database: DatabaseConfig;
	smtp: SmtpConfig | null;
	google: OAuthConfig | null;
	github: OAuthConfig | null;
	/** Directory with the built web app, or `null` to serve the API only. */
	webDir: string | null;
	/**
	 * Honor `X-Forwarded-For` (its right-most hop) for the client IP: `true`
	 * always (OCICAT_TRUST_PROXY=1), `false` never (0), `"auto"` (unset) only
	 * when the socket peer is loopback or a private address.
	 */
	trustProxy: TrustProxy;
	/** Files in S3-compatible storage; `null` keeps them on disk under `dataDir/files`. */
	s3: S3Config | null;
	/** Running in the official image (`OCICAT_IN_DOCKER=1`, set by its Dockerfile): messages add Docker hints. */
	inDocker: boolean;
	/** IANA zone whose calendar day is "today" for cycles (`OCICAT_TIMEZONE`, default `UTC`). */
	timeZone: string;
	/** Free space an upload to disk must leave on the volume (`OCICAT_MIN_FREE_MB`, default 512). */
	minFreeBytes: number;
	/** For tests only: how long a notice waits to be grouped (`OCICAT_MAIL_DELAY_MS`, default 2 min). */
	mailDelayMs: number;
	/** For tests only: how often the mail job and the digest sweep run (`OCICAT_MAIL_EVERY_MS`, default 30 s). */
	mailEveryMs: number;
	/**
	 * `OCICAT_ADOPT_DATABASE=<installation id>`: the data directory passes to the
	 * database this boot opens, when the id is the one its refusal named (see
	 * `databaseMark.ts`); `null` when unset or empty.
	 */
	adoptDatabase: string | null;
	/**
	 * `OCICAT_EXTENSION_DISABLED=1`: Ocicat starts without loading the module it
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

/**
 * The address the server listens on, `undefined` for every interface. A
 * localhost public URL (development) needs no setup link, so it listens on
 * 127.0.0.1 only: no other machine can reach it and create the first account.
 * In the image it listens on every interface, since only the container's
 * published port reaches it (and Docker decides where that port is open).
 */
export function listenHost(
	config: Pick<Config, "publicUrl" | "inDocker">,
): string | undefined {
	return isLocalOrigin(config.publicUrl) && !config.inDocker
		? "127.0.0.1"
		: undefined;
}

const EXAMPLE = "OCICAT_PUBLIC_URL=https://boards.example.com";

function parsePublicUrl(raw: string | undefined): string {
	const value = raw?.trim();
	if (!value) {
		throw new ConfigError(`OCICAT_PUBLIC_URL is not set. Example: ${EXAMPLE}`);
	}
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !/^https?:\/\//i.test(value)) {
		throw new ConfigError(
			`OCICAT_PUBLIC_URL must start with https:// (got “${value}”). Example: ${EXAMPLE}`,
		);
	}
	if (!/^https?:\/\//i.test(value)) {
		throw new ConfigError(
			`OCICAT_PUBLIC_URL must start with https:// (or http://). Try: OCICAT_PUBLIC_URL=https://${value.replace(/\/+$/, "")}`,
		);
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new ConfigError(
			`OCICAT_PUBLIC_URL is not a valid address. Example: ${EXAMPLE}`,
		);
	}
	if (url.username !== "" || url.password !== "") {
		throw new ConfigError(
			`OCICAT_PUBLIC_URL cannot include a user name or password. Example: ${EXAMPLE}`,
		);
	}
	if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
		throw new ConfigError(
			`OCICAT_PUBLIC_URL must use https:// (http is only accepted on localhost). Try: OCICAT_PUBLIC_URL=https://${url.host}`,
		);
	}
	if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
		throw new ConfigError(
			`OCICAT_PUBLIC_URL can only be the domain, without a path or parameters. Example: ${EXAMPLE}`,
		);
	}
	return url.origin;
}

function parsePort(raw: string | undefined): number {
	if (raw === undefined || raw.trim() === "") return 3000;
	const port = Number(raw);
	if (!/^\d+$/.test(raw.trim()) || port < 1 || port > 65535) {
		throw new ConfigError(
			`PORT must be a number between 1 and 65535 (got “${raw}”). Example: PORT=3000`,
		);
	}
	return port;
}

function parseOAuth(
	env: NodeJS.ProcessEnv,
	prefix: "GOOGLE" | "GITHUB",
): OAuthConfig | null {
	const clientId = env[`OCICAT_${prefix}_CLIENT_ID`]?.trim();
	const clientSecret = env[`OCICAT_${prefix}_CLIENT_SECRET`]?.trim();
	if (!clientId || !clientSecret) return null;
	return { clientId, clientSecret };
}

function parseExtensionDisabled(raw: string | undefined): boolean {
	const value = raw?.trim();
	if (!value || value === "0") return false;
	if (value === "1") return true;
	throw new ConfigError(
		`OCICAT_EXTENSION_DISABLED must be 1 (start without loading the module) or 0, or be left unset; got “${value}”. Example: OCICAT_EXTENSION_DISABLED=1`,
	);
}

function parseTrustProxy(raw: string | undefined): TrustProxy {
	const value = raw?.trim();
	if (!value) return "auto";
	if (value === "1") return true;
	if (value === "0") return false;
	throw new ConfigError(
		`OCICAT_TRUST_PROXY must be 1 (always trust) or 0 (never), or be left unset (automatic); got “${value}”. Example: OCICAT_TRUST_PROXY=1`,
	);
}

const DEFAULT_MIN_FREE_MB = 512;

function parseMinFreeBytes(raw: string | undefined): number {
	const value = raw?.trim();
	if (!value) return DEFAULT_MIN_FREE_MB * 1024 * 1024;
	if (!/^\d+$/.test(value))
		throw new ConfigError(
			`OCICAT_MIN_FREE_MB must be a whole number of megabytes (got “${value}”). Example: OCICAT_MIN_FREE_MB=${DEFAULT_MIN_FREE_MB}`,
		);
	return Number(value) * 1024 * 1024;
}

/** Defaults of the two test-only mail variables: core's `NOTICE_DELAY_MS` and `MAIL_EVERY_MS` (mailJobs.ts). */
const DEFAULT_MAIL_DELAY_MS = 120_000;
const DEFAULT_MAIL_EVERY_MS = 30_000;

/**
 * A whole number of milliseconds of at least `min` from a test-only variable
 * (`OCICAT_MAIL_DELAY_MS`, `OCICAT_MAIL_EVERY_MS`); `fallback` when unset.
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
			`${name} must be a whole number of milliseconds, ${min} or more (got “${value}”); it is only for tests. Example: ${name}=${fallback}`,
		);
	return Number(value);
}

const S3_REQUIRED = [
	"OCICAT_S3_ENDPOINT",
	"OCICAT_S3_BUCKET",
	"OCICAT_S3_ACCESS_KEY_ID",
	"OCICAT_S3_SECRET_ACCESS_KEY",
] as const;

/**
 * Reads `OCICAT_S3_*`. `null` when none is defined; a `ConfigError` naming the
 * missing variable when only some are. Needs nothing else from the
 * environment, so the CLI can use it without `OCICAT_PUBLIC_URL`.
 */
export function parseS3Config(env: NodeJS.ProcessEnv): S3Config | null {
	const get = (name: string) => env[name]?.trim() || undefined;
	const anyDefined = Object.keys(env).some(
		(k) => k.startsWith("OCICAT_S3_") && get(k) !== undefined,
	);
	if (!anyDefined) return null;
	for (const name of S3_REQUIRED) {
		if (get(name) === undefined)
			throw new ConfigError(
				`${name} is required when any OCICAT_S3_* variable is set. Example: ${name}=${S3_EXAMPLES[name]}`,
			);
	}
	const raw = get("OCICAT_S3_ENDPOINT") as string;
	const endpointExample =
		"OCICAT_S3_ENDPOINT=https://s3.eu-west-1.amazonaws.com";
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new ConfigError(
			`OCICAT_S3_ENDPOINT is not a valid address (it must start with https://). Example: ${endpointExample}`,
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new ConfigError(
			`OCICAT_S3_ENDPOINT must start with https:// (or http://). Example: ${endpointExample}`,
		);
	if (
		url.username !== "" ||
		url.password !== "" ||
		url.pathname !== "/" ||
		url.search !== "" ||
		url.hash !== ""
	)
		throw new ConfigError(
			`OCICAT_S3_ENDPOINT can only be the server, without a user name, path or parameters. Example: ${endpointExample}`,
		);
	const style = get("OCICAT_S3_PATH_STYLE");
	if (style !== undefined && style !== "1" && style !== "0")
		throw new ConfigError(
			`OCICAT_S3_PATH_STYLE must be 1 (bucket in the path) or 0 (bucket in the host); got “${style}”. Example: OCICAT_S3_PATH_STYLE=1`,
		);
	const prefix = (get("OCICAT_S3_PREFIX") ?? "ocicat/")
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
			"OCICAT_S3_PREFIX cannot have empty, “.” or “..” segments. Example: OCICAT_S3_PREFIX=ocicat/",
		);
	return {
		endpoint: url.origin,
		bucket: get("OCICAT_S3_BUCKET") as string,
		region: get("OCICAT_S3_REGION") ?? "auto",
		accessKeyId: get("OCICAT_S3_ACCESS_KEY_ID") as string,
		secretAccessKey: get("OCICAT_S3_SECRET_ACCESS_KEY") as string,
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
	OCICAT_S3_ENDPOINT: "https://s3.eu-west-1.amazonaws.com",
	OCICAT_S3_BUCKET: "ocicat-files",
	OCICAT_S3_ACCESS_KEY_ID: "AKIA…",
	OCICAT_S3_SECRET_ACCESS_KEY: "…",
};

/** `OCICAT_TIMEZONE`: an IANA zone name (`UTC` when unset); the runtime itself says what it knows. */
function parseTimeZone(raw: string | undefined): string {
	const value = raw?.trim();
	if (!value) return "UTC";
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: value });
	} catch {
		throw new ConfigError(
			`OCICAT_TIMEZONE is not a valid time zone: “${value}”. Use an IANA name. Example: OCICAT_TIMEZONE=America/Guayaquil`,
		);
	}
	return value;
}

const DATABASE_EXAMPLE =
	"OCICAT_DATABASE_URL=postgres://ocicat:password@db.example.com:5432/ocicat";
const DEFAULT_POOL = 10;

/**
 * `OCICAT_DATABASE_URL` (unset or empty: SQLite in `<dataDir>/ocicat.db`) and
 * `OCICAT_DATABASE_POOL` (2–50, default 10). A bad URL is never repeated: it
 * carries the password.
 */
function parseDatabase(
	env: NodeJS.ProcessEnv,
	dataDir: string,
): DatabaseConfig {
	const pool = parsePool(env.OCICAT_DATABASE_POOL);
	const url = env.OCICAT_DATABASE_URL?.trim();
	if (!url) return { dialect: "sqlite", path: join(dataDir, "ocicat.db") };
	if (!/^postgres(ql)?:\/\//i.test(url))
		throw new ConfigError(
			`OCICAT_DATABASE_URL must start with postgres:// or postgresql:// (for SQLite, leave it unset). Example: ${DATABASE_EXAMPLE}`,
		);
	let hostname = "";
	try {
		hostname = new URL(url).hostname;
	} catch {
		// reported below, like a URL without a server
	}
	if (hostname === "")
		throw new ConfigError(
			`OCICAT_DATABASE_URL is not a valid address: it needs the server (if the password has @, /, : or #, write them encoded, like %40). Example: ${DATABASE_EXAMPLE}`,
		);
	return { dialect: "postgres", url, pool };
}

function parsePool(raw: string | undefined): number {
	const value = raw?.trim();
	if (!value) return DEFAULT_POOL;
	const pool = Number(value);
	if (!/^\d+$/.test(value) || pool < 2 || pool > 50)
		throw new ConfigError(
			`OCICAT_DATABASE_POOL must be a whole number between 2 and 50 (got “${value}”). Example: OCICAT_DATABASE_POOL=${DEFAULT_POOL}`,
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
 * Query options of an `OCICAT_SMTP_URL` that nodemailer would apply over the
 * encryption Ocicat chose for the address (and that the admin screen reports):
 * the TLS switches, any `tls.` option and a well-known `service`, which brings
 * its own host, port and TLS settings. Compared without case.
 */
const SMTP_TLS_QUERY = new Set([
	"secure",
	"requiretls",
	"ignoretls",
	"opportunistictls",
	"service",
]);

function smtpUrlChangesTls(value: string): boolean {
	for (const key of new URL(value).searchParams.keys()) {
		const k = key.toLowerCase();
		if (SMTP_TLS_QUERY.has(k) || k.startsWith("tls.")) return true;
	}
	return false;
}

/**
 * The image caps V8's old space with `NODE_OPTIONS=--max-old-space-size=512`;
 * a `NODE_OPTIONS` of one's own replaces it. One line for the log when that
 * left the cap out (never changes the value), `null` otherwise.
 */
export function heapCapWarning(env: NodeJS.ProcessEnv): string | null {
	const options = env.NODE_OPTIONS?.trim();
	if (!options || /--max[-_]old[-_]space[-_]size\b/.test(options)) return null;
	return "Warning: NODE_OPTIONS has no --max-old-space-size, so the image's JavaScript memory cap (512 MB) does not apply and Ocicat may use a lot more memory; add --max-old-space-size=512 to your NODE_OPTIONS (docs/install/configuration.md, section NODE_OPTIONS).";
}

/** Reads and validates the environment; throws a one-line `ConfigError`. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
	const publicUrl = parsePublicUrl(env.OCICAT_PUBLIC_URL);
	const port = parsePort(env.PORT);

	const smtpUrl = env.OCICAT_SMTP_URL?.trim();
	let smtp: SmtpConfig | null = null;
	if (smtpUrl) {
		const from = env.OCICAT_MAIL_FROM?.trim();
		if (!from) {
			throw new ConfigError(
				"OCICAT_MAIL_FROM is required when OCICAT_SMTP_URL is set. Example: OCICAT_MAIL_FROM=Ocicat <no-reply@example.com>",
			);
		}
		if (!isSmtpUrl(smtpUrl)) {
			// Never repeat the value: it carries the password.
			throw new ConfigError(
				"OCICAT_SMTP_URL is not valid: it must start with smtp:// or smtps:// and name the server. Example: OCICAT_SMTP_URL=smtps://user:password@smtp.example.com:465",
			);
		}
		if (smtpUrlChangesTls(smtpUrl)) {
			throw new ConfigError(
				"OCICAT_SMTP_URL must not carry options that change encryption (secure, requireTLS, ignoreTLS, opportunisticTLS, service or tls.*): smtps:// means TLS and smtp:// means STARTTLS. For another kind of connection, remove OCICAT_SMTP_URL and choose it in Administration → Email.",
			);
		}
		smtp = { url: smtpUrl, from };
	}

	const webDir = env.OCICAT_WEB_DIR?.trim();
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
		trustProxy: parseTrustProxy(env.OCICAT_TRUST_PROXY),
		s3: parseS3Config(env),
		inDocker: env.OCICAT_IN_DOCKER?.trim() === "1",
		adoptDatabase: env.OCICAT_ADOPT_DATABASE?.trim() || null,
		extensionDisabled: parseExtensionDisabled(env.OCICAT_EXTENSION_DISABLED),
		timeZone: parseTimeZone(env.OCICAT_TIMEZONE),
		minFreeBytes: parseMinFreeBytes(env.OCICAT_MIN_FREE_MB),
		mailDelayMs: parseMillis(
			"OCICAT_MAIL_DELAY_MS",
			env.OCICAT_MAIL_DELAY_MS,
			DEFAULT_MAIL_DELAY_MS,
			0,
		),
		mailEveryMs: parseMillis(
			"OCICAT_MAIL_EVERY_MS",
			env.OCICAT_MAIL_EVERY_MS,
			DEFAULT_MAIL_EVERY_MS,
			1000,
		),
	};
}

/**
 * What the `ocicat` command line needs: where the data is, which database holds
 * the rest (SQLite in the data directory or PostgreSQL) and whether files are in S3.
 */
export type CliConfig = Pick<Config, "dataDir" | "s3" | "database">;

/** `OCICAT_DATA_DIR` as an absolute path (default `./data`). */
export function parseDataDir(env: NodeJS.ProcessEnv): string {
	return resolve(env.OCICAT_DATA_DIR?.trim() || "./data");
}

/**
 * The CLI's configuration: only `OCICAT_DATA_DIR`, `OCICAT_DATABASE_URL`,
 * `OCICAT_DATABASE_POOL` and `OCICAT_S3_*`, so it runs without
 * `OCICAT_PUBLIC_URL` or anything else the server needs. It never connects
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
