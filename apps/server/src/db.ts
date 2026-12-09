import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type Client, createClient } from "@libsql/client";
import {
	asDb,
	type Db,
	type Dialect,
	MIGRATIONS,
	type Migration,
	migrate,
	PG_CLIENT_TYPES,
	pendingMigrations,
	preparingShort,
	schema,
} from "@ocicat/core";
import { OcicatError, type Text } from "@ocicat/shared";
import { drizzle } from "drizzle-orm/libsql";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Config, DatabaseConfig } from "./config";
import { markRefusalBeforeOpening } from "./databaseMark";
import {
	type LockHold,
	type LockWatch,
	lockClientOptions,
	PG_LOCK_SQL,
	takeLockAgain,
	watchLock,
	withDeadline,
} from "./pgLock";

export { EXIT_LOCK_TAKEN, PG_LOCK_KEY } from "./pgLock";

export const BUSY_TIMEOUT_MS = 5000;
const KEEP_BACKUPS = 5;

/** A one-line, user-facing boot failure (no stack trace needed). */
export class BootError extends Error {
	constructor(
		message: string,
		/** Both languages, for the one a person reads on screen (the license page). */
		readonly text: Text = { es: message, en: message },
	) {
		super(message);
		this.name = "BootError";
	}
}

const oneLine = (err: unknown): string =>
	(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ");

/** `YYYYMMDD-HHMMSS` in UTC: the name of every backup, so name order is age order. */
export const stamp = (d: Date): string =>
	d
		.toISOString()
		.replace(/\.\d+Z$/, "")
		.replace(/[-:]/g, "")
		.replace("T", "-");

/**
 * Which copies count together: Ocicat's own (`pre-<tag>`) apart from each
 * module's (`pre-ext-<id>`), so that a module's updates never delete the copy
 * from before Ocicat's last one.
 */
const backupKind = (file: string): string =>
	/^ocicat-\d{8}-\d{6}-pre-(ext-[a-z0-9]+)\.db$/.exec(file)?.[1] ?? "ocicat";

function pruneBackups(dir: string): void {
	const byKind = new Map<string, string[]>();
	for (const file of readdirSync(dir)) {
		if (!/^ocicat-.*\.db$/.test(file)) continue;
		const kind = backupKind(file);
		byKind.set(kind, [...(byKind.get(kind) ?? []), file]);
	}
	for (const files of byKind.values()) {
		// Names start with a fixed-width UTC stamp, so name order is age order.
		files.sort();
		for (const file of files.slice(0, Math.max(0, files.length - KEEP_BACKUPS)))
			rmSync(join(dir, file), { force: true });
	}
}

/**
 * Writes a consistent copy of the database open in `client` to `target` (a
 * new file): `VACUUM INTO` reads one snapshot, committed WAL content included,
 * while other connections keep writing.
 */
export async function vacuumInto(
	client: Client,
	target: string,
): Promise<void> {
	await client.execute(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
}

/**
 * Snapshot with `vacuumInto`, written to a
 * temp name and renamed when complete. Any failure removes the partial file
 * and throws, so the caller never migrates without a backup.
 */
async function backupDatabase(
	client: Client,
	dataDir: string,
	/** What comes next: the first pending migration's tag, or `ext-<id>`. */
	label: string,
): Promise<void> {
	const backups = join(dataDir, "backups");
	const final = join(backups, `ocicat-${stamp(new Date())}-pre-${label}.db`);
	const partial = `${final}.tmp`;
	try {
		mkdirSync(backups, { recursive: true });
		rmSync(partial, { force: true });
		await vacuumInto(client, partial);
		renameSync(partial, final);
	} catch (err) {
		try {
			rmSync(partial, { force: true });
		} catch {
			// nothing to clean up (e.g. the directory itself is unusable)
		}
		const reason = oneLine(err);
		const en = `The backup could not be created in ${backups}: ${reason}. The database was not updated.`;
		throw new BootError(en, {
			es: `No se pudo crear la copia de seguridad en ${backups}: ${reason}. No se actualizó la base de datos.`,
			en,
		});
	}
	pruneBackups(backups);
}

/**
 * Written by `ocicat restore` into the data directory before its first move and
 * removed once the swap (or its undo) is complete. While it exists the data
 * directory may be half old, half restored: the server will not start.
 */
export const RESTORE_MARKER = ".restore-in-progress";

/** What the marker records, rewritten after every move. */
export type RestoreMark = {
	/** Folder with the live items moved aside. */
	previous: string;
	/** Folder with the prepared copy. */
	staging: string;
	/** Live items already in `previous`. */
	aside: string[];
	/** Items of the copy already in the data directory. */
	placed: string[];
};

const listOrNothing = (items: unknown): string =>
	Array.isArray(items) && items.length > 0 ? items.join(", ") : "nothing";

/**
 * The message for a data directory left mid-restore, or `null` when there is
 * no marker. Says which items are where and what to do.
 */
export function interruptedRestore(dataDir: string): string | null {
	const marker = join(dataDir, RESTORE_MARKER);
	let raw: string;
	try {
		raw = readFileSync(marker, "utf8");
	} catch (err) {
		if ((err as { code?: unknown }).code === "ENOENT") return null;
		raw = "";
	}
	let mark: Partial<RestoreMark> = {};
	try {
		mark = JSON.parse(raw);
	} catch {
		// unreadable: the generic advice below still holds
	}
	const where =
		typeof mark.previous === "string" && typeof mark.staging === "string"
			? ` What was there is in ${mark.previous} (already set aside: ${listOrNothing(mark.aside)}); the prepared copy is in ${mark.staging}; already placed in ${dataDir}: ${listOrNothing(mark.placed)}.`
			: "";
	return `A restore was interrupted half-way (${marker}) and ${dataDir} may hold old and restored data mixed together.${where} To go on, leave in ${dataDir} the ocicat.db, secret.key and files/ of only ONE of the two folders (without the ocicat.db-wal or ocicat.db-shm of the other), delete ${marker} and start Ocicat again. Delete nothing else until you have checked it.`;
}

/** The database of the process: exactly one per run (see `buildCtx`). */
export type OpenedDatabase = {
	db: Db;
	dialect: Dialect;
	/** Closes every connection (with PostgreSQL, the pool and then the lock). */
	close(): Promise<void>;
	/**
	 * SQLite only: a consistent copy of the open database in
	 * `<dataDir>/backups/ocicat-<stamp>-pre-<label>.db` (the 5 newest kept), as
	 * before Ocicat's own migrations. PostgreSQL has none: its copies are
	 * `pg_dump` or the provider's.
	 */
	backup?(label: string): Promise<void>;
};

export type OpenOptions = {
	/** Replaces the embedded migrations (tests). */
	migrations?: Migration[];
	/** Runs when there is something to migrate, before migrating (and before the SQLite copy). */
	beforeMigrating?: () => void;
	/** Where boot warnings go; `[ocicat] …` on stderr by default. */
	log?: (line: string) => void;
	/** Builds the PostgreSQL clients (tests pass a fake); postgres-js by default. */
	connect?: PgConnect;
	/** Waits between connection attempts (tests). */
	sleep?: (ms: number) => Promise<void>;
	/**
	 * PostgreSQL: another process took the lock while its connection was cut
	 * (see `watchLock`); the server stops. Only logged by default.
	 */
	onLockTaken?: (message: string) => void;
};

const warn = (line: string) => console.warn(`[ocicat] ${line}`);

/**
 * Opens the database `config.database` names and migrates it: SQLite in
 * `<dataDir>/ocicat.db` (created if needed) or PostgreSQL (`OCICAT_DATABASE_URL`,
 * see `openPostgres`). Throws if the database is from a newer version.
 *
 * Exactly one `Db` per database: the core write queue is keyed on its
 * identity. Both refuse a data directory a restore left half-way (with
 * PostgreSQL it still holds `secret.key` and `files/`).
 */
export async function openDatabase(
	config: Config,
	options: OpenOptions = {},
): Promise<OpenedDatabase> {
	prepareDataDir(config);
	// A data directory that belongs to another database: refuse before touching either.
	const refusal = markRefusalBeforeOpening(
		config,
		databaseWhere(config.database),
	);
	if (refusal !== null) throw new BootError(refusal);
	if (config.database.dialect === "postgres")
		return openPostgres(config, config.database, options);
	const { db, close, backup } = await openSqlite(
		config,
		config.database.path,
		options,
	);
	return { db, dialect: "sqlite", close, backup };
}

function prepareDataDir(config: Config): void {
	try {
		mkdirSync(config.dataDir, { recursive: true });
		// An existing folder owned by someone else passes mkdir: try a real write.
		const probe = join(config.dataDir, `.write-test-${process.pid}`);
		writeFileSync(probe, "");
		rmSync(probe);
	} catch (err) {
		const hint = config.inDocker
			? " In Docker: sudo chown -R 10001:10001 <volume folder>"
			: "";
		throw new BootError(
			`Cannot write to OCICAT_DATA_DIR (${config.dataDir}): ${oneLine(err)}.${hint}`,
		);
	}
	const interrupted = interruptedRestore(config.dataDir);
	if (interrupted !== null) throw new BootError(interrupted);
}

/**
 * Opens (creating if needed) the SQLite file and migrates it. If the file
 * already existed and migrations are pending, it is copied to
 * `<dataDir>/backups/` first.
 */
async function openSqlite(
	config: Config,
	file: string,
	options: OpenOptions,
): Promise<{
	db: Db;
	close(): Promise<void>;
	backup(label: string): Promise<void>;
}> {
	const existed = existsSync(file);

	// `timeout` is the busy timeout the client applies to every connection it
	// opens, including the ones it creates for transactions; a PRAGMA would
	// only reach the connection that happened to run it.
	let client: Client;
	try {
		client = createClient({ url: `file:${file}`, timeout: BUSY_TIMEOUT_MS });
	} catch (err) {
		throw new BootError(`Cannot open the database (${file}): ${oneLine(err)}`);
	}
	const opened = client;
	const close = async () => opened.close();
	try {
		await client.execute("PRAGMA journal_mode = WAL");
		await client.execute("PRAGMA foreign_keys = ON");
		await client.execute(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
		const db = drizzle(client, { schema });

		const pending = await pendingMigrations(db, options.migrations);
		const first = pending[0];
		if (first !== undefined) options.beforeMigrating?.();
		if (first !== undefined && existed) {
			await backupDatabase(client, config.dataDir, first);
		}
		await migrate(
			db,
			options.migrations ? { migrations: options.migrations } : {},
		);
		const backup = (label: string) =>
			backupDatabase(opened, config.dataDir, label);
		return { db, close, backup };
	} catch (err) {
		opened.close();
		// Already worded for people (newer database, failed backup): pass through.
		if (err instanceof OcicatError || err instanceof BootError) throw err;
		throw new BootError(`Cannot open the database (${file}): ${oneLine(err)}`);
	}
}

// ── PostgreSQL ──────────────────────────────────────────────────────────────

/** How the PostgreSQL clients are built: postgres-js, or a fake in tests. */
export type PgConnect = (url: string, options: PgOptions) => postgres.Sql;

/** Connection attempts at boot; each one ends after `PG_CONNECT_TIMEOUT_S` at most. */
const PG_ATTEMPTS = 3;
const PG_CONNECT_TIMEOUT_S = 3;
/** Pauses between attempts: 3 × 3 s + 0.75 s stays under 10 s. */
const PG_RETRY_WAITS_MS = [250, 500];
/** Hard limit for all the attempts together, waits included. */
const PG_CONNECT_BUDGET_MS = 9_800;
const PG_MIN_VERSION = 140000;
const PG_MAX_TESTED_MAJOR = 17;
/** SQLSTATEs worth another attempt: the server is starting, or full. */
const PG_TRANSIENT = new Set(["57P03", "53300"]);

const silent = () => {};

type PgOptions = postgres.Options<Record<string, postgres.PostgresType>>;
/** Builds a client for the configured server with these options (TLS already set). */
type PgOpen = (options: PgOptions) => postgres.Sql;

/**
 * What postgres-js gets from `OCICAT_DATABASE_URL`. It sends every parameter
 * it does not know to PostgreSQL as a setting (FATAL 42704), so Ocicat takes
 * these two out:
 * - `sslrootcert`: `system` is full verification with the system's
 *   authorities; a file path is a CA to verify the server against
 *   (certificate and host name).
 * - `channel_binding` (in Neon's URLs): postgres-js 3.4.9 speaks
 *   SCRAM-SHA-256 without channel binding, so it is dropped; anything but
 *   `disable` gets a warning in `notes`.
 */
function pgTarget(url: string): {
	url: string;
	tls: Pick<PgOptions, "ssl">;
	notes: string[];
} {
	const parsed = new URL(url);
	const notes: string[] = [];
	const binding = parsed.searchParams.get("channel_binding");
	if (binding !== null) {
		parsed.searchParams.delete("channel_binding");
		if (binding !== "disable")
			notes.push(
				`Warning: removing channel_binding=${binding} from OCICAT_DATABASE_URL: Ocicat's PostgreSQL client does not do channel binding (SCRAM-SHA-256-PLUS). It connects with SCRAM-SHA-256 and the TLS that sslmode asks for.`,
			);
	}
	const root = parsed.searchParams.get("sslrootcert");
	if (root === null)
		return {
			url: binding === null ? url : parsed.toString(),
			tls: {},
			notes,
		};
	parsed.searchParams.delete("sslrootcert");
	if (root === "system")
		return { url: parsed.toString(), tls: { ssl: "verify-full" }, notes };
	let ca: string;
	try {
		ca = readFileSync(root, "utf8");
	} catch (err) {
		const code = (err as { code?: unknown }).code;
		throw new BootError(
			`Cannot read the certificate named by sslrootcert in OCICAT_DATABASE_URL (${root}): ${typeof code === "string" ? code : oneLine(err)}.`,
		);
	}
	return { url: parsed.toString(), tls: { ssl: { ca } }, notes };
}

/** The database for messages: the SQLite file, or PostgreSQL's `host:port/database` (never the URL). */
export function databaseWhere(database: DatabaseConfig): string {
	return database.dialect === "postgres"
		? pgWhere(database.url)
		: database.path;
}

/** `host:port/database` of a URL `loadConfig` accepted: what messages show instead of it. */
function pgWhere(url: string): string {
	const u = new URL(url);
	const name =
		decodeURIComponent(u.pathname.slice(1)) || decodeURIComponent(u.username);
	return `${u.hostname}:${u.port || "5432"}/${name}`;
}

/** One line of `err` without the URL or its password (raw or decoded). */
function pgReason(err: unknown, url: string): string {
	const e = err as { message?: unknown; code?: unknown };
	let text =
		(typeof e?.message === "string" && e.message.trim()) ||
		(typeof e?.code === "string" && e.code) ||
		String(err);
	if (err instanceof postgres.PostgresError && !text.includes(err.code))
		text = `${text} (${err.code})`;
	let raw = "";
	try {
		raw = new URL(url).password;
	} catch {
		// loadConfig already checked it
	}
	const secrets = [url, raw, safeDecode(raw)].filter((x) => x.length > 0);
	for (const secret of secrets) text = text.replaceAll(secret, "***");
	return oneLine(text);
}

const safeDecode = (s: string): string => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};

/**
 * The setting PostgreSQL did not recognize (42704 at connection time): a URL
 * parameter postgres-js passed on as a setting; `null` for any other error.
 */
function unknownSetting(err: unknown): string | null {
	if (!(err instanceof postgres.PostgresError) || err.code !== "42704")
		return null;
	return /parameter "([^"]+)"/.exec(err.message)?.[1] ?? null;
}

/** A network failure or a server not ready yet; not what PostgreSQL refused. */
const transient = (err: unknown): boolean =>
	!(err instanceof postgres.PostgresError) || PG_TRANSIENT.has(err.code);

const formatVersion = (num: number): string =>
	`${Math.floor(num / 10000)}.${num % 10000}`;

/**
 * PostgreSQL in this order: a dedicated connection (never recycled) takes the
 * session advisory lock, so a second Ocicat on the same database refuses to
 * start; the server version is checked (14 or newer; newer than 17 only
 * warns); then the pool (`OCICAT_DATABASE_POOL` connections, int8 parsed as a
 * number, NOTICEs silent) migrates. The automatic pre-migration copy does not
 * exist here: the log says to use `pg_dump` or the provider's backups (and
 * `ocicat backup --files-only` for `secret.key` and the files).
 * Messages name `host:port/database`, never the URL or its password.
 */
async function openPostgres(
	config: Config,
	database: Extract<DatabaseConfig, { dialect: "postgres" }>,
	options: OpenOptions,
): Promise<OpenedDatabase> {
	const { url } = database;
	const connect: PgConnect = options.connect ?? postgres;
	const sleep =
		options.sleep ??
		((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const log = options.log ?? warn;
	const where = pgWhere(url);
	const target = pgTarget(url);
	for (const note of target.notes) log(note);
	const open: PgOpen = (more) =>
		connect(target.url, { ...target.tls, ...more });

	let watch: LockWatch | undefined;
	const lockClosed = (client: postgres.Sql) => watch?.closed(client);
	const lock = await lockDatabase(url, where, open, sleep, lockClosed);
	let pool: postgres.Sql | undefined;
	try {
		const [row] = await lock.client.unsafe("SHOW server_version_num");
		const version = Number(
			(row as { server_version_num?: unknown }).server_version_num,
		);
		if (version < PG_MIN_VERSION)
			throw new BootError(
				`PostgreSQL ${formatVersion(version)} in ${where} is too old: Ocicat needs PostgreSQL 14 or newer.`,
			);
		if (Math.floor(version / 10000) > PG_MAX_TESTED_MAJOR)
			log(
				`Warning: PostgreSQL ${formatVersion(version)} is newer than the versions Ocicat is tested with (14 to 17).`,
			);
		if (existsSync(join(config.dataDir, "ocicat.db")))
			log(
				`Warning: ignoring the SQLite database ${join(config.dataDir, "ocicat.db")}: the data is in PostgreSQL (${where}).`,
			);

		pool = open({
			max: database.pool,
			onnotice: silent,
			// int8 instants as numbers; booleans written as the services write them.
			types: PG_CLIENT_TYPES,
		});
		// Short statements with parameters are prepared per connection: one round
		// trip instead of two for each repeated one (preparingShort).
		const db = asDb(drizzlePg(preparingShort(pool), { schema }));
		const list = options.migrations ?? MIGRATIONS.postgres;
		const pending = await pendingMigrations(db, list);
		if (pending.length > 0) {
			options.beforeMigrating?.();
			if (pending.length < list.length)
				log(
					`Upgrading the database (${where}) without a prior backup: with PostgreSQL, Ocicat does not copy the database. Make your backups with pg_dump or with your provider's (secret.key and the files, with ocicat backup --files-only).`,
				);
		}
		await migrate(db, { migrations: list });
		const opened = pool;
		const watching = watchLock({
			hold: lock,
			relock: (previousPid) => takeLockAgain(open, previousPid, lockClosed),
			log,
			onTaken: options.onLockTaken ?? log,
			where,
			reason: (err) => pgReason(err, url),
		});
		watch = watching;
		return {
			db,
			dialect: "postgres",
			close: async () => {
				const current = await watching.stop();
				await opened.end();
				await current.client.end();
			},
		};
	} catch (err) {
		await pool?.end({ timeout: 0 }).catch(() => {});
		await lock.client.end({ timeout: 0 }).catch(() => {});
		if (err instanceof OcicatError || err instanceof BootError) throw err;
		throw new BootError(
			`Cannot open the PostgreSQL database (${where}): ${pgReason(err, url)}`,
		);
	}
}

/**
 * Connects the lock client and takes the advisory lock on it: up to 3
 * attempts, all within `PG_CONNECT_BUDGET_MS`. postgres-js retries inside a
 * query on its own (a server that closes the connection, or answers 53300),
 * so every attempt also has a hard deadline of its own. The connection is
 * never recycled: postgres-js would drop a session lock silently with it.
 * `onclose` hears when the connection of a client closes (`watchLock`).
 */
async function lockDatabase(
	url: string,
	where: string,
	open: PgOpen,
	sleep: (ms: number) => Promise<void>,
	onclose: (client: postgres.Sql) => void,
): Promise<LockHold> {
	const started = Date.now();
	for (let attempt = 1; ; attempt++) {
		let made: postgres.Sql | undefined;
		made = open({
			...lockClientOptions(() => {
				if (made) onclose(made);
			}),
			connect_timeout: PG_CONNECT_TIMEOUT_S,
		});
		const client = made;
		const budget = PG_CONNECT_BUDGET_MS - (Date.now() - started);
		let locked: unknown;
		let pid: unknown;
		try {
			const [row] = await withDeadline(
				client.unsafe(PG_LOCK_SQL),
				Math.min(PG_CONNECT_TIMEOUT_S * 1000, budget),
			);
			locked = (row as { locked?: unknown }).locked;
			pid = (row as { pid?: unknown }).pid;
		} catch (err) {
			// Not awaited: a client stuck connecting must not hold the boot.
			client.end({ timeout: 0 }).catch(() => {});
			if (!transient(err)) {
				const setting = unknownSetting(err);
				throw new BootError(
					`PostgreSQL refused the connection to ${where}: ${pgReason(err, url)}. ${
						setting !== null
							? `OCICAT_DATABASE_URL carries the parameter “${setting}”, which PostgreSQL does not recognize: remove it from the URL.`
							: "Check the user, the password and the database name in OCICAT_DATABASE_URL."
					}`,
				);
			}
			const wait = PG_RETRY_WAITS_MS[attempt - 1] ?? 0;
			// Another attempt needs at least a second of the budget after its wait.
			const left = PG_CONNECT_BUDGET_MS - (Date.now() - started) - wait;
			if (attempt >= PG_ATTEMPTS || left < 1000)
				throw new BootError(
					`Cannot connect to PostgreSQL at ${where} (${attempt} attempts): ${pgReason(err, url)}. Check OCICAT_DATABASE_URL and that the database is running and accepts connections from here.`,
				);
			await sleep(wait);
			continue;
		}
		if (locked !== true) {
			await client.end({ timeout: 0 }).catch(() => {});
			throw new BootError(
				`Another Ocicat is already using this database (${where}). Ocicat runs as a single process per database: stop the other one before starting this one.`,
			);
		}
		return { client, pid };
	}
}
