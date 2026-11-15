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
import {
	type Db,
	type Migration,
	migrate,
	pendingMigrations,
	schema,
} from "@cactusdeck/pulso-core";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { type Client, createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import type { Config } from "./config";

export const BUSY_TIMEOUT_MS = 5000;
const KEEP_BACKUPS = 5;

/** A one-line, user-facing boot failure (no stack trace needed). */
export class BootError extends Error {
	constructor(message: string) {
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

function pruneBackups(dir: string): void {
	// Names start with a fixed-width UTC stamp, so name order is age order.
	const files = readdirSync(dir)
		.filter((f) => /^pulso-.*\.db$/.test(f))
		.sort();
	for (const file of files.slice(0, Math.max(0, files.length - KEEP_BACKUPS))) {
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
	firstPendingTag: string,
): Promise<void> {
	const backups = join(dataDir, "backups");
	const final = join(
		backups,
		`pulso-${stamp(new Date())}-pre-${firstPendingTag}.db`,
	);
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
		throw new BootError(
			`No se pudo crear la copia de seguridad en ${backups}: ${reason}. No se actualizó la base de datos.`,
		);
	}
	pruneBackups(backups);
}

/**
 * Written by `pulso restore` into the data directory before its first move and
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
	Array.isArray(items) && items.length > 0 ? items.join(", ") : "nada";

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
			? ` Lo que había está en ${mark.previous} (ya apartado: ${listOrNothing(mark.aside)}); la copia preparada está en ${mark.staging}; en ${dataDir} ya se colocó: ${listOrNothing(mark.placed)}.`
			: "";
	return `Una restauración se interrumpió a mitad (${marker}) y ${dataDir} puede tener mezclados datos viejos y restaurados.${where} Para seguir, deja en ${dataDir} pulso.db, secret.key y files/ de UNA sola de las dos carpetas (sin pulso.db-wal ni pulso.db-shm de la otra), borra ${marker} y vuelve a arrancar Pulso. No borres nada más hasta comprobarlo.`;
}

/**
 * Opens (creating if needed) `<dataDir>/pulso.db` and migrates it. If the file
 * already existed and migrations are pending, it is copied to
 * `<dataDir>/backups/` first. Throws if the database is from a newer version.
 *
 * Exactly one `Db` per file: the core write queue is keyed on its identity.
 * `options.migrations` replaces the embedded list (tests);
 * `options.beforeMigrating` runs when there is something to migrate, before
 * the pre-migration copy (the heartbeat says so). Refuses a data directory a
 * restore left half-way.
 */
export async function openDatabase(
	config: Config,
	options: { migrations?: Migration[]; beforeMigrating?: () => void } = {},
): Promise<{ db: Db; close(): Promise<void> }> {
	try {
		mkdirSync(config.dataDir, { recursive: true });
		// An existing folder owned by someone else passes mkdir: try a real write.
		const probe = join(config.dataDir, `.write-test-${process.pid}`);
		writeFileSync(probe, "");
		rmSync(probe);
	} catch (err) {
		const hint = config.inDocker
			? " En Docker: sudo chown -R 10001:10001 <carpeta del volumen>"
			: "";
		throw new BootError(
			`No se puede escribir en PULSO_DATA_DIR (${config.dataDir}): ${oneLine(err)}.${hint}`,
		);
	}
	const interrupted = interruptedRestore(config.dataDir);
	if (interrupted !== null) throw new BootError(interrupted);
	const file = join(config.dataDir, "pulso.db");
	const existed = existsSync(file);

	// `timeout` is the busy timeout the client applies to every connection it
	// opens, including the ones it creates for transactions; a PRAGMA would
	// only reach the connection that happened to run it.
	let client: Client;
	try {
		client = createClient({ url: `file:${file}`, timeout: BUSY_TIMEOUT_MS });
	} catch (err) {
		throw new BootError(
			`No se puede abrir la base de datos (${file}): ${oneLine(err)}`,
		);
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
		return { db, close };
	} catch (err) {
		opened.close();
		// Already worded for people (newer database, failed backup): pass through.
		if (err instanceof PulsoError || err instanceof BootError) throw err;
		throw new BootError(
			`No se puede abrir la base de datos (${file}): ${oneLine(err)}`,
		);
	}
}
