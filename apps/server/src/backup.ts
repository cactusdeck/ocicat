import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import {
	chmod,
	copyFile,
	cp,
	lstat,
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	rmdir,
	stat,
	statfs,
	writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { createClient } from "@libsql/client";
import { knownMigrationTags } from "@ocicat/core";
import type { CliConfig, DatabaseConfig } from "./config";
import { readVersion } from "./ctx";
import { DATABASE_MARK } from "./databaseMark";
import {
	BUSY_TIMEOUT_MS,
	interruptedRestore,
	RESTORE_MARKER,
	type RestoreMark,
	stamp,
	vacuumInto,
} from "./db";
import { MODULE_FILE } from "./license/moduleFile";

/**
 * Full backups (`ocicat backup`) and restores (`ocicat restore`).
 *
 * A backup is a directory `<dataDir>/backups/<YYYYMMDD-HHMMSS>/` holding
 * `ocicat.db` (a `VACUUM INTO` snapshot, safe while the server writes),
 * `secret.key`, `files/` (disk storage only), `extensions/` (the signed
 * module, if any; also with S3) and `manifest.json`. It is built
 * under a `.partial` name and renamed only once complete and checked.
 *
 * A files-only backup (`--files-only`, the only kind with PostgreSQL, whose
 * database is copied with `pg_dump` or the provider's tools) is the same
 * folder without `ocicat.db`; its manifest says `filesOnly: true`, the dialect
 * and `schema: null`. Its restore only replaces `secret.key`, `files/` and
 * `extensions/`. A restore leaves `extensions/` as the copy had it: a copy
 * without a module removes the one installed.
 *
 * A restore never leaves a half-restored data directory: the copy is staged
 * beside the live data and checked first; then the live items are moved
 * aside to `before-restore-<stamp>/` and the staged ones moved in (renames on
 * one volume). If any move fails, the moves are undone.
 */

/** Written by the running server every 10 s and removed when it stops. */
export const HEARTBEAT_FILE = ".running";
export const HEARTBEAT_EVERY_MS = 10_000;
/** A heartbeat younger than this means the server is running: restore refuses. */
export const HEARTBEAT_FRESH_MS = 30_000;
/**
 * A heartbeat that says "migrating" holds restore off this long: the database
 * driver is synchronous, so the timer cannot beat while a migration runs.
 */
export const HEARTBEAT_MIGRATING_MS = 6 * 3600_000;
/** Half-made backups and restores older than this are left by killed runs. */
const STALE_AFTER_MS = 24 * 3600_000;
/**
 * Full backups kept, and as many files-only ones (counted apart); the
 * pre-migration files `db.ts` writes keep their own limit.
 */
export const KEEP_FULL_BACKUPS = 7;
/** Free space a backup or restore must leave on the volume, for SQLite. */
const FREE_MARGIN_BYTES = 512 * 1024 * 1024;
const FULL_BACKUP_NAME = /^\d{8}-\d{6}$/;
const PARTIAL_BACKUP_NAME = /^\d{8}-\d{6}\.partial$/;
const STAGED_RESTORE_NAME = /^\.restore-\d{8}-\d{6}$/;

const DB = "ocicat.db";
const KEY = "secret.key";
const FILES = "files";
/** The signed module's folder: only `module.ocicatmod` is copied (never a temporary file). */
const EXTENSIONS = "extensions";
const MANIFEST = "manifest.json";
/**
 * Everything a restore replaces. `backups/` and the heartbeat are never
 * touched. The data directory's mark goes aside too: the next boot writes it
 * again for the restored database.
 */
const LIVE_ITEMS = [
	DB,
	`${DB}-wal`,
	`${DB}-shm`,
	`${DB}-journal`,
	KEY,
	FILES,
	EXTENSIONS,
	DATABASE_MARK,
] as const;
/**
 * What SQLite keeps beside the database and deletes itself when the last connection to it
 * closes: another process's (a backup that ends) or one of this process that libsql closes
 * only once it is collected. One that is gone when its turn to move comes needs no move.
 */
const SQLITE_COMPANIONS: ReadonlySet<string> = new Set([
	`${DB}-wal`,
	`${DB}-shm`,
	`${DB}-journal`,
]);
/** What a files-only restore replaces: the database stays as it is. */
const FILES_ONLY_ITEMS = [KEY, FILES, EXTENSIONS] as const;

/** A one-line, user-facing failure of a backup or restore. */
export class BackupError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "BackupError";
	}
}

export type BackupManifest = {
	/** Ocicat version that made the copy. */
	version: string;
	/** Last migration tag applied in the copied database; `null` in a files-only copy. */
	schema: string | null;
	/** ISO instant. */
	createdAt: string;
	/** Files were in S3, so `files/` is not in the copy. */
	s3: boolean;
	/** `secret.key` is in the copy (false when the installation had none). */
	secretKey: boolean;
	/**
	 * What `files/` holds, checked on restore; `null` with S3 (the attachments
	 * are in the bucket, not in the copy). Absent in copies made before it existed.
	 */
	attachments?: { count: number; bytes: number } | null;
	/** Only `secret.key` and `files/` (`--files-only`); absent in full copies. */
	filesOnly?: boolean;
	/** The database of the installation; only in files-only copies. */
	database?: DatabaseConfig["dialect"];
	/** `extensions/module.ocicatmod` is in the copy; absent in copies made before it existed (none). */
	module?: boolean;
};

export type BackupResult = {
	dir: string;
	bytes: number;
	s3: boolean;
	secretKey: boolean;
	/** Attachments copied (0 with S3). */
	files: number;
	/** Things worth saying that did not stop the backup. */
	warnings: string[];
};

type FreeBytes = (dir: string) => Promise<number>;

export type BackupOptions = {
	now?: number;
	/** Only `secret.key` and `files/`, without the database (`--files-only`). */
	filesOnly?: boolean;
	/** Free bytes on the volume holding `dir` (tests). */
	freeBytes?: FreeBytes;
};

export type RestoreOptions = BackupOptions & {
	/** Moves one item; `fs.rename` by default (tests inject failures). */
	rename?: (from: string, to: string) => Promise<void>;
};

export type RestoreResult = {
	/** Where the replaced data went; `null` when there was none. */
	previous: string | null;
	manifest: BackupManifest;
	/** Things worth saying that did not stop the restore. */
	warnings: string[];
};

const oneLine = (err: unknown): string =>
	(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ");
const codeOf = (err: unknown): unknown => (err as { code?: unknown })?.code;
const megabytes = (n: number): string => `${Math.ceil(n / 1024 / 1024)} MB`;

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch (err) {
		if (codeOf(err) === "ENOENT") return false;
		throw err;
	}
}

/** Bytes and regular files under `path` (0 when missing). */
async function treeSize(
	path: string,
): Promise<{ bytes: number; files: number }> {
	let info: Awaited<ReturnType<typeof lstat>>;
	try {
		info = await lstat(path);
	} catch (err) {
		if (codeOf(err) === "ENOENT") return { bytes: 0, files: 0 };
		throw err;
	}
	if (!info.isDirectory())
		return { bytes: Number(info.size), files: info.isFile() ? 1 : 0 };
	let bytes = 0;
	let files = 0;
	for (const name of await readdir(path)) {
		const sub = await treeSize(join(path, name));
		bytes += sub.bytes;
		files += sub.files;
	}
	return { bytes, files };
}

async function volumeFree(dir: string): Promise<number> {
	const s = await statfs(dir);
	return s.bavail * s.bsize;
}

/** Free bytes, or `null` (with a warning) when the volume cannot say. */
async function readFree(
	freeBytes: FreeBytes,
	dir: string,
	warnings: string[],
): Promise<number | null> {
	try {
		return await freeBytes(dir);
	} catch (err) {
		const code = codeOf(err);
		warnings.push(
			`the free space in ${dir} could not be measured (${typeof code === "string" ? code : "unknown error"}); going on without checking it`,
		);
		return null;
	}
}

const countFiles = (n: number): string => `${n} ${n === 1 ? "file" : "files"}`;

/** The heartbeat's content; anything unreadable counts as an ordinary beat. */
function parseBeat(raw: string): { migrating: boolean } {
	try {
		return { migrating: JSON.parse(raw)?.migrating === true };
	} catch {
		return { migrating: false };
	}
}

const newerVersion = (tag: string) =>
	new BackupError(
		`This backup comes from a newer version of Ocicat (${tag}). Update Ocicat before restoring it.`,
	);

/**
 * Checks a database copy (never the live one): switches it out of WAL so it
 * is one self-contained file, runs `PRAGMA integrity_check` and returns its
 * applied migration tags in name order (= application order).
 */
async function inspectCopy(file: string): Promise<string[]> {
	const client = createClient({ url: `file:${file}` });
	let tags: string[];
	try {
		await client.execute("PRAGMA journal_mode = DELETE");
		const verdict = (await client.execute("PRAGMA integrity_check")).rows
			.map((r) => String(r[0]))
			.join("; ");
		if (verdict !== "ok") throw new Error(verdict);
		tags = (
			await client.execute("SELECT tag FROM __ocicat_migrations ORDER BY tag")
		).rows.map((r) => String(r[0]));
	} catch (err) {
		throw new BackupError(
			`The database in the backup is damaged or is not an Ocicat database (${file}): ${oneLine(err)}`,
		);
	} finally {
		client.close();
	}
	if (tags.length === 0)
		throw new BackupError(
			`The database in the backup is not an Ocicat database (${file}): it has no applied migrations.`,
		);
	return tags;
}

/** Copies `secret.key` if there is one, always mode 600. */
async function copyKey(from: string, to: string): Promise<boolean> {
	if (!(await exists(from))) return false;
	await copyFile(from, to);
	await chmod(to, 0o600);
	return true;
}

/** Copies `files/` keeping modes and times (the orphan purge reads the times). */
async function copyFiles(from: string, to: string): Promise<void> {
	await cp(from, to, {
		recursive: true,
		preserveTimestamps: true,
		errorOnExist: true,
		force: false,
		// Half-written uploads (`<key>.<uuid>.tmp`) are not files yet.
		filter: (src) => !src.endsWith(".tmp"),
	});
}

/** Copies the signed module, if there is one, mode 600 in a 700 folder. */
async function copyModule(dataDir: string, to: string): Promise<boolean> {
	const from = join(dataDir, EXTENSIONS, MODULE_FILE);
	if (!(await exists(from))) return false;
	await mkdir(join(to, EXTENSIONS), { mode: 0o700 });
	await copyFile(from, join(to, EXTENSIONS, MODULE_FILE));
	await chmod(join(to, EXTENSIONS, MODULE_FILE), 0o600);
	return true;
}

/** True when the backup in `dir` says it is files-only; anything unreadable counts as full. */
async function isFilesOnly(dir: string): Promise<boolean> {
	try {
		return (
			JSON.parse(await readFile(join(dir, MANIFEST), "utf8"))?.filesOnly ===
			true
		);
	} catch {
		return false;
	}
}

/**
 * Keeps `KEEP_FULL_BACKUPS` backups of the kind just made (full and
 * files-only are counted apart, so a run of files-only copies never deletes
 * the full ones) and never deletes `made`, the one just created, even when
 * folders with later stamps exist (a clock that was once ahead, a copy
 * brought in by hand). Says so when that happens.
 */
async function pruneBackups(
	backups: string,
	made: string,
	filesOnly: boolean,
	warnings: string[],
): Promise<void> {
	const others: string[] = [];
	for (const e of await readdir(backups, { withFileTypes: true }))
		if (
			e.isDirectory() &&
			FULL_BACKUP_NAME.test(e.name) &&
			e.name !== made &&
			(await isFilesOnly(join(backups, e.name))) === filesOnly
		)
			others.push(e.name);
	others.sort();
	const later = others.filter((n) => n > made);
	if (later.length > 0)
		warnings.push(
			`there are ${later.length} backup(s) dated after this one (${later.join(", ")}): was the clock ahead? This backup is kept anyway`,
		);
	for (const name of others.slice(
		0,
		Math.max(0, others.length - (KEEP_FULL_BACKUPS - 1)),
	))
		await rm(join(backups, name), { recursive: true, force: true });
}

/** Folders in `dir` whose names match and whose last change is older than 24 h. */
async function staleFolders(
	dir: string,
	pattern: RegExp,
	now: number,
): Promise<string[]> {
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch (err) {
		if (codeOf(err) === "ENOENT") return [];
		throw err;
	}
	const stale: string[] = [];
	for (const name of entries) {
		if (!pattern.test(name)) continue;
		let info: Awaited<ReturnType<typeof lstat>>;
		try {
			info = await lstat(join(dir, name));
		} catch (err) {
			// A parallel run (cron and a manual backup) removed it after our readdir.
			if (codeOf(err) === "ENOENT") continue;
			throw err;
		}
		if (info.isDirectory() && now - info.mtimeMs > STALE_AFTER_MS)
			stale.push(join(dir, name));
	}
	return stale;
}

/**
 * Removes the `.partial` backups and `.restore-*` stagings a killed run left
 * more than 24 h ago, one line each. A staging is never removed while a
 * restore marker exists: it may hold half of the data.
 */
async function removeStale(
	dataDir: string,
	now: number,
	warnings: string[],
): Promise<void> {
	for (const path of await staleFolders(
		join(dataDir, "backups"),
		PARTIAL_BACKUP_NAME,
		now,
	)) {
		await rm(path, { recursive: true, force: true });
		warnings.push(
			`removed a half-made backup left by an interrupted run: ${path}`,
		);
	}
	if (await exists(join(dataDir, RESTORE_MARKER))) return;
	for (const path of await staleFolders(dataDir, STAGED_RESTORE_NAME, now)) {
		await rm(path, { recursive: true, force: true });
		warnings.push(
			`removed a half-done restore left by an interrupted run: ${path}`,
		);
	}
}

/** Refuses to work on a data directory a restore left half-way. */
function assertNotMidRestore(dataDir: string): void {
	const interrupted = interruptedRestore(dataDir);
	if (interrupted !== null) throw new BackupError(interrupted);
}

/**
 * Makes a backup in `<dataDir>/backups/<stamp>/` and keeps the 7 newest of
 * its kind. Safe while the server runs. With S3 the attachments are not
 * copied: the bucket must be backed up with the provider's tools. With
 * `filesOnly` the database is left out (the only kind with PostgreSQL).
 */
export async function createBackup(
	config: CliConfig,
	opts: BackupOptions = {},
): Promise<BackupResult> {
	const now = opts.now ?? Date.now();
	const filesOnly = opts.filesOnly === true;
	const live = join(config.dataDir, DB);
	if (!filesOnly && config.database.dialect === "postgres")
		throw new BackupError(
			"With PostgreSQL, ocicat backup does not copy the database: copy it with pg_dump or with your provider's backups, and use ocicat backup --files-only for secret.key and the files.",
		);
	if (filesOnly) {
		if (!(await exists(config.dataDir)))
			throw new BackupError(
				`The data folder ${config.dataDir} does not exist; check OCICAT_DATA_DIR.`,
			);
	} else if (!(await exists(live)))
		throw new BackupError(
			`There is no database in ${live}; check OCICAT_DATA_DIR.`,
		);
	// A copy of a half-restored directory would be worse than none (and pruning
	// would make room for it by deleting a good one).
	assertNotMidRestore(config.dataDir);
	const s3 = config.s3 !== null;
	const warnings: string[] = [];
	const backups = join(config.dataDir, "backups");
	await mkdir(backups, { recursive: true });
	await removeStale(config.dataDir, now, warnings);

	// A backup must never be what fills the disk.
	const need =
		(filesOnly
			? 0
			: (await treeSize(live)).bytes + (await treeSize(`${live}-wal`)).bytes) +
		(s3 ? 0 : (await treeSize(join(config.dataDir, FILES))).bytes) +
		FREE_MARGIN_BYTES;
	const free = await readFree(opts.freeBytes ?? volumeFree, backups, warnings);
	const parts = [
		...(filesOnly ? [] : ["database"]),
		...(s3 ? [] : ["files"]),
		"512 MB spare",
	].join(" + ");
	if (free !== null && free < need)
		throw new BackupError(
			`Not enough space for the backup: it needs ${megabytes(need)} (${parts}) and there are ${megabytes(free)} free in ${backups}.`,
		);

	const name = stamp(new Date(now));
	const final = join(backups, name);
	const partial = join(backups, `${name}.partial`);
	await rm(partial, { recursive: true, force: true });
	await mkdir(partial, { mode: 0o700 });
	let result: BackupResult;
	try {
		let schema: string | null = null;
		if (!filesOnly) {
			const copy = join(partial, DB);
			const client = createClient({
				url: `file:${live}`,
				timeout: BUSY_TIMEOUT_MS,
			});
			try {
				await vacuumInto(client, copy);
			} finally {
				client.close();
			}
			await chmod(copy, 0o600);
			const tags = await inspectCopy(copy);
			schema = tags[tags.length - 1] as string;
		}
		const secretKey = await copyKey(
			join(config.dataDir, KEY),
			join(partial, KEY),
		);
		let attachments: { count: number; bytes: number } | null = null;
		if (!s3) {
			if (await exists(join(config.dataDir, FILES)))
				await copyFiles(join(config.dataDir, FILES), join(partial, FILES));
			const copied = await treeSize(join(partial, FILES));
			attachments = { count: copied.files, bytes: copied.bytes };
		}
		const files = attachments?.count ?? 0;
		const module = await copyModule(config.dataDir, partial);
		const manifest: BackupManifest = {
			version: readVersion(),
			schema,
			createdAt: new Date(now).toISOString(),
			s3,
			secretKey,
			attachments,
			module,
			...(filesOnly
				? { filesOnly: true, database: config.database.dialect }
				: {}),
		};
		await writeFile(
			join(partial, MANIFEST),
			`${JSON.stringify(manifest, null, 2)}\n`,
			{ mode: 0o600 },
		);
		const bytes = (await treeSize(partial)).bytes;
		try {
			await rename(partial, final);
		} catch (err) {
			if (codeOf(err) === "ENOTEMPTY" || codeOf(err) === "EEXIST")
				throw new BackupError(
					`There is already a backup in ${final}; try again in a second.`,
				);
			throw err;
		}
		result = { dir: final, bytes, s3, secretKey, files, warnings };
	} catch (err) {
		await rm(partial, { recursive: true, force: true }).catch(() => {});
		if (err instanceof BackupError) throw err;
		throw new BackupError(
			`The backup could not be created in ${backups}: ${oneLine(err)}`,
		);
	}
	try {
		await pruneBackups(backups, name, filesOnly, warnings);
	} catch (err) {
		warnings.push(`the old backups could not be deleted: ${oneLine(err)}`);
	}
	return result;
}

async function readManifest(dir: string): Promise<BackupManifest> {
	let raw: string;
	try {
		raw = await readFile(join(dir, MANIFEST), "utf8");
	} catch (err) {
		if (codeOf(err) === "ENOENT" || codeOf(err) === "ENOTDIR")
			throw new BackupError(
				`${dir} is not an Ocicat backup (${MANIFEST} is missing).`,
			);
		throw new BackupError(
			`Cannot read ${join(dir, MANIFEST)}: ${oneLine(err)}`,
		);
	}
	let m: Partial<Record<keyof BackupManifest, unknown>>;
	try {
		m = JSON.parse(raw);
	} catch {
		m = {};
	}
	if (
		typeof m?.version !== "string" ||
		!(
			typeof m.schema === "string" ||
			(m.schema === null && m.filesOnly === true)
		) ||
		!(m.filesOnly === undefined || typeof m.filesOnly === "boolean") ||
		!(
			m.database === undefined ||
			m.database === "sqlite" ||
			m.database === "postgres"
		) ||
		typeof m.createdAt !== "string" ||
		typeof m.s3 !== "boolean" ||
		typeof m.secretKey !== "boolean" ||
		!(m.module === undefined || typeof m.module === "boolean") ||
		!(
			m.attachments === undefined ||
			m.attachments === null ||
			(typeof (m.attachments as { count?: unknown }).count === "number" &&
				typeof (m.attachments as { bytes?: unknown }).bytes === "number")
		)
	)
		throw new BackupError(
			`${join(dir, MANIFEST)} is damaged: it is not an Ocicat backup that can be restored.`,
		);
	return m as BackupManifest;
}

async function assertStopped(dataDir: string, now: number): Promise<void> {
	const file = join(dataDir, HEARTBEAT_FILE);
	let beat: number;
	let migrating = false;
	try {
		beat = (await stat(file)).mtimeMs;
		migrating = parseBeat(await readFile(file, "utf8")).migrating;
	} catch (err) {
		if (codeOf(err) === "ENOENT") return;
		throw err;
	}
	if (migrating && now - beat < HEARTBEAT_MIGRATING_MS)
		throw new BackupError(
			`Ocicat is migrating the database (${file} says so): wait for it to finish and stop Ocicat before restoring (docker compose stop ocicat). If the server died in the middle of the migration, wait until 6 hours have passed since that file was last written, or delete it by hand.`,
		);
	// A heartbeat from the future (clock changed) counts as fresh.
	if (now - beat < HEARTBEAT_FRESH_MS)
		throw new BackupError(
			"Stop Ocicat before restoring: docker compose stop ocicat",
		);
}

/**
 * Restores the backup in `dir` into `config.dataDir`. Refuses while the
 * server's heartbeat is fresh, a copy from a newer Ocicat, and a damaged
 * copy, all before touching anything. What was there is moved to
 * `<dataDir>/before-restore-<stamp>/`; `backups/` is left alone. With
 * `filesOnly` it takes only files-only copies and replaces only `secret.key`
 * and `files/`; without it, it refuses them.
 */
export async function restoreBackup(
	config: CliConfig,
	dir: string,
	opts: RestoreOptions = {},
): Promise<RestoreResult> {
	const now = opts.now ?? Date.now();
	const move = opts.rename ?? rename;
	const filesOnly = opts.filesOnly === true;
	const source = resolve(dir);
	const dataDir = config.dataDir;
	const manifest = await readManifest(source);
	if (filesOnly && manifest.filesOnly !== true)
		throw new BackupError(
			`${source} is a full backup (it holds the database), not a files-only one: --files-only only restores backups made with ocicat backup --files-only. The current data was not touched.`,
		);
	if (!filesOnly && manifest.filesOnly === true)
		throw new BackupError(
			`${source} is a files-only backup (secret.key and files/, no database): restore it with ocicat restore --files-only ${source}. The current data was not touched.`,
		);
	const known = knownMigrationTags();
	if (manifest.schema !== null && !known.includes(manifest.schema))
		throw newerVersion(manifest.schema);
	assertNotMidRestore(dataDir);
	await assertStopped(dataDir, now);
	if (!filesOnly && !(await exists(join(source, DB))))
		throw new BackupError(
			`${source} is not an Ocicat backup: ${DB} is missing.`,
		);
	if (manifest.secretKey && !(await exists(join(source, KEY))))
		throw new BackupError(
			`The backup is incomplete: secret.key is missing from ${source} (its ${MANIFEST} says it holds one). Without it, the stored secrets cannot be read. The current data was not touched.`,
		);

	if (
		manifest.module === true &&
		!(await exists(join(source, EXTENSIONS, MODULE_FILE)))
	)
		throw new BackupError(
			`The backup is incomplete: ${EXTENSIONS}/${MODULE_FILE} is missing from ${source} (its ${MANIFEST} says it holds the module). The current data was not touched.`,
		);

	await mkdir(dataDir, { recursive: true });
	const warnings: string[] = [];
	await removeStale(dataDir, now, warnings);
	if (!manifest.s3 && manifest.attachments === undefined)
		warnings.push(
			"this backup comes from an earlier version and does not say how many attachments it holds: it could not be checked that files/ is complete",
		);
	const need = (await treeSize(source)).bytes + FREE_MARGIN_BYTES;
	const free = await readFree(opts.freeBytes ?? volumeFree, dataDir, warnings);
	if (free !== null && free < need)
		throw new BackupError(
			`Not enough space to restore the backup: it needs ${megabytes(need)} (the backup + 512 MB spare) and there are ${megabytes(free)} free in ${dataDir}.`,
		);

	const name = stamp(new Date(now));
	const staging = join(dataDir, `.restore-${name}`);
	const previous = join(dataDir, `before-restore-${name}`);
	if (await exists(previous))
		throw new BackupError(`${previous} already exists; try again in a second.`);

	// 1. Stage and check the copy beside the live data (same volume).
	await rm(staging, { recursive: true, force: true });
	await mkdir(staging, { mode: 0o700 });
	try {
		if (!filesOnly) {
			await copyFile(join(source, DB), join(staging, DB));
			await chmod(join(staging, DB), 0o600);
			const unknown = (await inspectCopy(join(staging, DB))).filter(
				(tag) => !known.includes(tag),
			);
			if (unknown.length > 0)
				throw newerVersion(unknown[unknown.length - 1] as string);
		}
		await copyKey(join(source, KEY), join(staging, KEY));
		if (manifest.module === true) await copyModule(source, staging);
		if (await exists(join(source, FILES)))
			await copyFiles(join(source, FILES), join(staging, FILES));
		const expected = manifest.s3 ? null : manifest.attachments;
		if (expected) {
			const got = await treeSize(join(staging, FILES));
			if (got.files !== expected.count || got.bytes !== expected.bytes)
				throw new BackupError(
					`The backup is incomplete: files/ has ${countFiles(got.files)} (${got.bytes} bytes) and its ${MANIFEST} says ${countFiles(expected.count)} (${expected.bytes} bytes). The current data was not touched.`,
				);
		}
	} catch (err) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		if (err instanceof BackupError) throw err;
		throw new BackupError(
			`The backup could not be prepared: ${oneLine(err)}. The current data was not touched.`,
		);
	}

	// 2. Swap: live items aside, staged items in; undo on any failure. The
	// copy may have taken minutes: a server started meanwhile stops it here.
	try {
		await assertStopped(dataDir, now);
	} catch (err) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		throw err;
	}
	// The marker says, after every move, which items are where; the server
	// will not start while it exists (a kill or power cut mid-swap).
	const present: string[] = [];
	const moved: string[] = [];
	const placed: string[] = [];
	const marker = join(dataDir, RESTORE_MARKER);
	const mark = () => {
		const state: RestoreMark = {
			previous,
			staging,
			aside: [...moved],
			placed: [...placed],
		};
		writeFileSync(marker, `${JSON.stringify(state, null, 2)}\n`);
	};
	// A files-only copy without secret.key leaves the live key alone: the
	// database (not restored) is still encrypted with it.
	const replaced: readonly string[] = !filesOnly
		? LIVE_ITEMS
		: manifest.secretKey
			? FILES_ONLY_ITEMS
			: FILES_ONLY_ITEMS.filter((item) => item !== KEY);
	if (filesOnly && !manifest.secretKey)
		warnings.push(
			"the backup has no secret.key: the current key is kept, the one the database is encrypted with",
		);
	try {
		for (const item of replaced)
			if (await exists(join(dataDir, item))) present.push(item);
		const staged = await readdir(staging);
		mark();
		if (present.length > 0) await mkdir(previous, { mode: 0o700 });
		for (const item of present) {
			try {
				await move(join(dataDir, item), join(previous, item));
			} catch (err) {
				if (
					SQLITE_COMPANIONS.has(item) &&
					(err as NodeJS.ErrnoException).code === "ENOENT"
				)
					continue;
				throw err;
			}
			moved.push(item);
			mark();
		}
		for (const item of staged) {
			await move(join(staging, item), join(dataDir, item));
			placed.push(item);
			mark();
		}
	} catch (err) {
		let stuck = false;
		for (const item of [...placed].reverse()) {
			try {
				await move(join(dataDir, item), join(staging, item));
				placed.splice(placed.indexOf(item), 1);
			} catch {
				stuck = true;
			}
		}
		for (const item of [...moved].reverse()) {
			try {
				await move(join(previous, item), join(dataDir, item));
				moved.splice(moved.indexOf(item), 1);
			} catch {
				stuck = true;
			}
		}
		if (stuck) {
			try {
				mark();
			} catch {
				// the marker from the last successful move still stands
			}
			throw new BackupError(
				`The backup could not be restored (${oneLine(err)}) nor fully undone: what was there is in ${previous} and the prepared copy in ${staging}; ${marker} says what is where and Ocicat will not start until this is solved. Delete nothing and put it in place by hand.`,
			);
		}
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		// Empty again; `rmdir` would never remove anything still in it.
		if (present.length > 0) await rmdir(previous).catch(() => {});
		rmSync(marker, { force: true });
		throw new BackupError(
			`The backup could not be restored: ${oneLine(err)}. The current data is as it was.`,
		);
	}
	rmSync(marker, { force: true });
	await rmdir(staging).catch(() => {});
	return {
		previous: present.length > 0 ? previous : null,
		manifest,
		warnings,
	};
}

/**
 * Touches `<dataDir>/.running` now and every `everyMs` until `stop()`, which
 * removes it. The content says whether the server is migrating
 * (`setMigrating`), which holds restore off for 6 h instead of 30 s. A file
 * that cannot be written warns once and never throws.
 */
export function startHeartbeat(
	dataDir: string,
	opts: {
		everyMs?: number;
		warn?: (line: string) => void;
		/** Writes one beat; tests count the attempts through it. */
		write?: (file: string, text: string) => void;
	} = {},
): { stop(): void; setMigrating(on: boolean): void } {
	const file = join(dataDir, HEARTBEAT_FILE);
	let migrating = false;
	const warn =
		opts.warn ?? ((line: string) => console.warn(`[ocicat] ${line}`));
	const write =
		opts.write ?? ((f: string, text: string) => writeFileSync(f, text));
	let warned = false;
	const beat = () => {
		try {
			// Before the first boot creates it, the data directory may not exist.
			mkdirSync(dataDir, { recursive: true });
			write(
				file,
				`${JSON.stringify({ at: new Date().toISOString(), migrating })}\n`,
			);
		} catch (err) {
			if (warned) return;
			warned = true;
			const code = codeOf(err);
			warn(
				`cannot write ${file} (${typeof code === "string" ? code : "unknown error"}); “ocicat restore” will not know whether Ocicat is running`,
			);
		}
	};
	beat();
	const timer = setInterval(beat, opts.everyMs ?? HEARTBEAT_EVERY_MS);
	timer.unref();
	let stopped = false;
	return {
		setMigrating(on) {
			migrating = on;
			if (!stopped) beat();
		},
		stop() {
			if (stopped) return;
			stopped = true;
			clearInterval(timer);
			try {
				rmSync(file, { force: true });
			} catch {
				// not a file we can remove (e.g. a directory in its place)
			}
		},
	};
}
