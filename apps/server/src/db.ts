import {
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import {
	type Db,
	type Migration,
	migrate,
	pendingMigrations,
	schema,
} from "@cactusdeck/pulso-core";
import { type Client, createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import type { Config } from "./config";

const BUSY_TIMEOUT_MS = 5000;
const KEEP_BACKUPS = 5;

/** A one-line, user-facing boot failure (no stack trace needed). */
export class BootError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "BootError";
	}
}

const stamp = (d: Date): string =>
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
 * Snapshot with `VACUUM INTO` (consistent whatever the WAL holds), written to a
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
		await client.execute(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
		renameSync(partial, final);
	} catch (err) {
		try {
			rmSync(partial, { force: true });
		} catch {
			// nothing to clean up (e.g. the directory itself is unusable)
		}
		const reason = (err instanceof Error ? err.message : String(err)).replace(
			/\s+/g,
			" ",
		);
		throw new BootError(
			`No se pudo crear la copia de seguridad en ${backups}: ${reason}. No se actualizó la base de datos.`,
		);
	}
	pruneBackups(backups);
}

/**
 * Opens (creating if needed) `<dataDir>/pulso.db` and migrates it. If the file
 * already existed and migrations are pending, it is copied to
 * `<dataDir>/backups/` first. Throws if the database is from a newer version.
 *
 * Exactly one `Db` per file: the core write queue is keyed on its identity.
 * `options.migrations` replaces the embedded list (tests).
 */
export async function openDatabase(
	config: Config,
	options: { migrations?: Migration[] } = {},
): Promise<{ db: Db; close(): Promise<void> }> {
	mkdirSync(config.dataDir, { recursive: true });
	const file = join(config.dataDir, "pulso.db");
	const existed = existsSync(file);

	// `timeout` is the busy timeout the client applies to every connection it
	// opens, including the ones it creates for transactions; a PRAGMA would
	// only reach the connection that happened to run it.
	const client = createClient({
		url: `file:${file}`,
		timeout: BUSY_TIMEOUT_MS,
	});
	const close = async () => client.close();
	try {
		await client.execute("PRAGMA journal_mode = WAL");
		await client.execute("PRAGMA foreign_keys = ON");
		await client.execute(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
		const db = drizzle(client, { schema });

		const pending = await pendingMigrations(db, options.migrations);
		const first = pending[0];
		if (first !== undefined && existed) {
			await backupDatabase(client, config.dataDir, first);
		}
		await migrate(db, options);
		return { db, close };
	} catch (err) {
		client.close();
		throw err;
	}
}
