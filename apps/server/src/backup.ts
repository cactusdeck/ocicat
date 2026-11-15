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
import { knownMigrationTags } from "@cactusdeck/pulso-core";
import { createClient } from "@libsql/client";
import type { CliConfig } from "./config";
import { readVersion } from "./ctx";
import { BUSY_TIMEOUT_MS, stamp, vacuumInto } from "./db";

/**
 * Full backups (`pulso backup`) and restores (`pulso restore`).
 *
 * A backup is a directory `<dataDir>/backups/<YYYYMMDD-HHMMSS>/` holding
 * `pulso.db` (a `VACUUM INTO` snapshot, safe while the server writes),
 * `secret.key`, `files/` (disk storage only) and `manifest.json`. It is built
 * under a `.partial` name and renamed only once complete and checked.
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
/** Full backups kept; the pre-migration files `db.ts` writes keep their own limit. */
export const KEEP_FULL_BACKUPS = 7;
/** Free space a backup or restore must leave on the volume, for SQLite. */
const FREE_MARGIN_BYTES = 512 * 1024 * 1024;
const FULL_BACKUP_NAME = /^\d{8}-\d{6}$/;

const DB = "pulso.db";
const KEY = "secret.key";
const FILES = "files";
const MANIFEST = "manifest.json";
/** Everything a restore replaces. `backups/` and the heartbeat are never touched. */
const LIVE_ITEMS = [
	DB,
	`${DB}-wal`,
	`${DB}-shm`,
	`${DB}-journal`,
	KEY,
	FILES,
] as const;

/** A one-line, user-facing failure of a backup or restore. */
export class BackupError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "BackupError";
	}
}

export type BackupManifest = {
	/** Pulso version that made the copy. */
	version: string;
	/** Last migration tag applied in the copied database. */
	schema: string;
	/** ISO instant. */
	createdAt: string;
	/** Files were in S3, so `files/` is not in the copy. */
	s3: boolean;
	/** `secret.key` is in the copy (false when the installation had none). */
	secretKey: boolean;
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
			`no se pudo medir el espacio libre en ${dir} (${typeof code === "string" ? code : "error desconocido"}); se sigue sin comprobarlo`,
		);
		return null;
	}
}

const newerVersion = (tag: string) =>
	new BackupError(
		`Esta copia es de una versión más nueva de Pulso (${tag}). Actualiza Pulso antes de restaurarla.`,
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
			await client.execute("SELECT tag FROM __pulso_migrations ORDER BY tag")
		).rows.map((r) => String(r[0]));
	} catch (err) {
		throw new BackupError(
			`La base de datos de la copia está dañada o no es de Pulso (${file}): ${oneLine(err)}`,
		);
	} finally {
		client.close();
	}
	if (tags.length === 0)
		throw new BackupError(
			`La base de datos de la copia no es de Pulso (${file}): no tiene migraciones aplicadas.`,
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

async function pruneFullBackups(backups: string): Promise<void> {
	const names = (await readdir(backups, { withFileTypes: true }))
		.filter((e) => e.isDirectory() && FULL_BACKUP_NAME.test(e.name))
		.map((e) => e.name)
		.sort();
	for (const name of names.slice(
		0,
		Math.max(0, names.length - KEEP_FULL_BACKUPS),
	))
		await rm(join(backups, name), { recursive: true, force: true });
}

/**
 * Makes a full backup in `<dataDir>/backups/<stamp>/` and keeps the 7 newest.
 * Safe while the server runs. With S3 the attachments are not copied: the
 * bucket must be backed up with the provider's tools.
 */
export async function createBackup(
	config: CliConfig,
	opts: BackupOptions = {},
): Promise<BackupResult> {
	const now = opts.now ?? Date.now();
	const live = join(config.dataDir, DB);
	if (!(await exists(live)))
		throw new BackupError(
			`No hay base de datos en ${live}; revisa PULSO_DATA_DIR.`,
		);
	const s3 = config.s3 !== null;
	const warnings: string[] = [];
	const backups = join(config.dataDir, "backups");
	await mkdir(backups, { recursive: true });

	// A backup must never be what fills the disk under SQLite.
	const need =
		(await treeSize(live)).bytes +
		(await treeSize(`${live}-wal`)).bytes +
		(s3 ? 0 : (await treeSize(join(config.dataDir, FILES))).bytes) +
		FREE_MARGIN_BYTES;
	const free = await readFree(opts.freeBytes ?? volumeFree, backups, warnings);
	if (free !== null && free < need)
		throw new BackupError(
			`No hay espacio para la copia: hacen falta ${megabytes(need)} (base de datos${s3 ? "" : " + archivos"} + 512 MB de margen) y quedan ${megabytes(free)} libres en ${backups}.`,
		);

	const name = stamp(new Date(now));
	const final = join(backups, name);
	const partial = join(backups, `${name}.partial`);
	await rm(partial, { recursive: true, force: true });
	await mkdir(partial, { mode: 0o700 });
	let result: BackupResult;
	try {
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
		const secretKey = await copyKey(
			join(config.dataDir, KEY),
			join(partial, KEY),
		);
		let files = 0;
		if (!s3 && (await exists(join(config.dataDir, FILES)))) {
			await copyFiles(join(config.dataDir, FILES), join(partial, FILES));
			files = (await treeSize(join(partial, FILES))).files;
		}
		const manifest: BackupManifest = {
			version: readVersion(),
			schema: tags[tags.length - 1] as string,
			createdAt: new Date(now).toISOString(),
			s3,
			secretKey,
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
					`Ya hay una copia en ${final}; vuelve a intentarlo dentro de un segundo.`,
				);
			throw err;
		}
		result = { dir: final, bytes, s3, secretKey, files, warnings };
	} catch (err) {
		await rm(partial, { recursive: true, force: true }).catch(() => {});
		if (err instanceof BackupError) throw err;
		throw new BackupError(
			`No se pudo crear la copia en ${backups}: ${oneLine(err)}`,
		);
	}
	try {
		await pruneFullBackups(backups);
	} catch (err) {
		warnings.push(`no se pudieron borrar las copias antiguas: ${oneLine(err)}`);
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
				`${dir} no es una copia de Pulso (falta ${MANIFEST}).`,
			);
		throw new BackupError(
			`No se puede leer ${join(dir, MANIFEST)}: ${oneLine(err)}`,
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
		typeof m.schema !== "string" ||
		typeof m.createdAt !== "string" ||
		typeof m.s3 !== "boolean" ||
		typeof m.secretKey !== "boolean"
	)
		throw new BackupError(
			`${join(dir, MANIFEST)} está dañado: no es una copia de Pulso que se pueda restaurar.`,
		);
	return m as BackupManifest;
}

async function assertStopped(dataDir: string, now: number): Promise<void> {
	let beat: number;
	try {
		beat = (await stat(join(dataDir, HEARTBEAT_FILE))).mtimeMs;
	} catch (err) {
		if (codeOf(err) === "ENOENT") return;
		throw err;
	}
	// A heartbeat from the future (clock changed) counts as fresh.
	if (now - beat < HEARTBEAT_FRESH_MS)
		throw new BackupError(
			"Detén Pulso antes de restaurar: docker compose stop pulso",
		);
}

/**
 * Restores the backup in `dir` into `config.dataDir`. Refuses while the
 * server's heartbeat is fresh, a copy from a newer Pulso, and a damaged
 * copy, all before touching anything. What was there is moved to
 * `<dataDir>/before-restore-<stamp>/`; `backups/` is left alone.
 */
export async function restoreBackup(
	config: CliConfig,
	dir: string,
	opts: RestoreOptions = {},
): Promise<RestoreResult> {
	const now = opts.now ?? Date.now();
	const move = opts.rename ?? rename;
	const source = resolve(dir);
	const dataDir = config.dataDir;
	const manifest = await readManifest(source);
	const known = knownMigrationTags();
	if (!known.includes(manifest.schema)) throw newerVersion(manifest.schema);
	await assertStopped(dataDir, now);
	if (!(await exists(join(source, DB))))
		throw new BackupError(`${source} no es una copia de Pulso: falta ${DB}.`);

	await mkdir(dataDir, { recursive: true });
	const warnings: string[] = [];
	const need = (await treeSize(source)).bytes + FREE_MARGIN_BYTES;
	const free = await readFree(opts.freeBytes ?? volumeFree, dataDir, warnings);
	if (free !== null && free < need)
		throw new BackupError(
			`No hay espacio para restaurar la copia: hacen falta ${megabytes(need)} (la copia + 512 MB de margen) y quedan ${megabytes(free)} libres en ${dataDir}.`,
		);

	const name = stamp(new Date(now));
	const staging = join(dataDir, `.restore-${name}`);
	const previous = join(dataDir, `before-restore-${name}`);
	if (await exists(previous))
		throw new BackupError(
			`Ya existe ${previous}; vuelve a intentarlo dentro de un segundo.`,
		);

	// 1. Stage and check the copy beside the live data (same volume).
	await rm(staging, { recursive: true, force: true });
	await mkdir(staging, { mode: 0o700 });
	try {
		await copyFile(join(source, DB), join(staging, DB));
		await chmod(join(staging, DB), 0o600);
		const unknown = (await inspectCopy(join(staging, DB))).filter(
			(tag) => !known.includes(tag),
		);
		if (unknown.length > 0)
			throw newerVersion(unknown[unknown.length - 1] as string);
		await copyKey(join(source, KEY), join(staging, KEY));
		if (await exists(join(source, FILES)))
			await copyFiles(join(source, FILES), join(staging, FILES));
	} catch (err) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		if (err instanceof BackupError) throw err;
		throw new BackupError(
			`No se pudo preparar la copia: ${oneLine(err)}. Los datos actuales no se tocaron.`,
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
	const present: string[] = [];
	const moved: string[] = [];
	const placed: string[] = [];
	try {
		for (const item of LIVE_ITEMS)
			if (await exists(join(dataDir, item))) present.push(item);
		const staged = await readdir(staging);
		if (present.length > 0) await mkdir(previous, { mode: 0o700 });
		for (const item of present) {
			await move(join(dataDir, item), join(previous, item));
			moved.push(item);
		}
		for (const item of staged) {
			await move(join(staging, item), join(dataDir, item));
			placed.push(item);
		}
	} catch (err) {
		const stuck: string[] = [];
		for (const item of placed.reverse())
			await move(join(dataDir, item), join(staging, item)).catch(() =>
				stuck.push(item),
			);
		for (const item of moved.reverse())
			await move(join(previous, item), join(dataDir, item)).catch(() =>
				stuck.push(item),
			);
		if (stuck.length > 0)
			throw new BackupError(
				`No se pudo restaurar la copia (${oneLine(err)}) ni deshacerlo del todo: lo que había está en ${previous} y la copia preparada en ${staging}. No borres nada y colócalo a mano.`,
			);
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		// Empty again; `rmdir` would never remove anything still in it.
		if (present.length > 0) await rmdir(previous).catch(() => {});
		throw new BackupError(
			`No se pudo restaurar la copia: ${oneLine(err)}. Los datos actuales siguen como estaban.`,
		);
	}
	await rmdir(staging).catch(() => {});
	return {
		previous: present.length > 0 ? previous : null,
		manifest,
		warnings,
	};
}

/**
 * Touches `<dataDir>/.running` now and every `everyMs` until `stop()`, which
 * removes it. A file that cannot be written warns once and never throws.
 */
export function startHeartbeat(
	dataDir: string,
	opts: { everyMs?: number; warn?: (line: string) => void } = {},
): { stop(): void } {
	const file = join(dataDir, HEARTBEAT_FILE);
	const warn = opts.warn ?? ((line: string) => console.warn(`[pulso] ${line}`));
	let warned = false;
	const beat = () => {
		try {
			// Before the first boot creates it, the data directory may not exist.
			mkdirSync(dataDir, { recursive: true });
			writeFileSync(file, `${new Date().toISOString()}\n`);
		} catch (err) {
			if (warned) return;
			warned = true;
			const code = codeOf(err);
			warn(
				`no se puede escribir ${file} (${typeof code === "string" ? code : "error desconocido"}); «pulso restore» no sabrá si Pulso está en marcha`,
			);
		}
	};
	beat();
	const timer = setInterval(beat, opts.everyMs ?? HEARTBEAT_EVERY_MS);
	timer.unref();
	let stopped = false;
	return {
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
