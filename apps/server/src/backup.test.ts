import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { agentWebhooks, knownMigrationTags } from "@ocicat/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	BackupError,
	createBackup,
	HEARTBEAT_FILE,
	restoreBackup,
	startHeartbeat,
} from "./backup";
import type { CliConfig } from "./config";
import { buildCtx, secretKeyPath } from "./ctx";
import {
	BootError,
	openDatabase,
	RESTORE_MARKER,
	type RestoreMark,
} from "./db";
import { testConfig } from "./testing";
import { guardSecretKey } from "./webhooks";

const serverRoot = new URL("..", import.meta.url).pathname;
const T0 = Date.UTC(2026, 10, 15, 10, 0, 0);
const MIN = 60_000;
const children: ChildProcess[] = [];
afterEach(() => {
	for (const c of children.splice(0)) c.kill("SIGKILL");
});

/** A data directory with a migrated database, a key, two attachments and a note row. */
async function installation(overrides: Partial<CliConfig> = {}) {
	const full = testConfig();
	const config: CliConfig = {
		dataDir: full.dataDir,
		s3: null,
		database: full.database,
		...overrides,
	};
	await (await openDatabase(full)).close();
	await sqlRun(
		config,
		"INSERT INTO instance_settings (key, value) VALUES ('note', 'before')",
	);
	writeFileSync(secretKeyPath(config), "original-key", { mode: 0o600 });
	chmodSync(secretKeyPath(config), 0o600);
	const files = join(config.dataDir, "files", "ab");
	mkdirSync(files, { recursive: true });
	writeFileSync(join(files, "ab000000-0000-4000-8000-000000000001"), "one");
	writeFileSync(join(files, "ab000000-0000-4000-8000-000000000002"), "two");
	chmodSync(join(files, "ab000000-0000-4000-8000-000000000002"), 0o640);
	return config;
}

function dbUrl(file: string) {
	return { url: `file:${file}` };
}

async function sqlRun(config: CliConfig, statement: string) {
	const c = createClient(dbUrl(join(config.dataDir, "ocicat.db")));
	try {
		await c.execute(statement);
	} finally {
		c.close();
	}
}

/** Runs statements in a child process that exits without closing (as a killed server would). */
function sqlInChild(file: string, statements: string[]) {
	const r = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`import { createClient } from "@libsql/client";
const c = createClient({ url: process.argv[1] });
for (const s of JSON.parse(process.argv[2])) await c.execute(s);
process.exit(0);`,
			`file:${file}`,
			JSON.stringify(statements),
		],
		{ cwd: serverRoot, encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(r.stderr);
}

async function query(file: string, statement: string) {
	const c = createClient(dbUrl(file));
	try {
		return (await c.execute(statement)).rows;
	} finally {
		c.close();
	}
}

async function note(file: string): Promise<unknown> {
	const rows = await query(
		file,
		"SELECT value FROM instance_settings WHERE key = 'note'",
	);
	return rows[0]?.value ?? null;
}

const live = (config: CliConfig, ...p: string[]) => join(config.dataDir, ...p);

/** The CLI's view of a fresh SQLite data directory (nothing created yet). */
function sqliteAt(dataDir = testConfig().dataDir): CliConfig {
	return {
		dataDir,
		s3: null,
		database: { dialect: "sqlite", path: join(dataDir, "ocicat.db") },
	};
}

describe("createBackup", () => {
	it("copies the database, secret.key (600) and files/ with their modes, and writes the manifest", async () => {
		const config = await installation();
		chmodSync(secretKeyPath(config), 0o644); // loosened by someone: the copy is 600 anyway
		const result = await createBackup(config, { now: T0 });
		expect(result.dir).toBe(join(config.dataDir, "backups", "20261115-100000"));
		expect(result.s3).toBe(false);
		expect(result.secretKey).toBe(true);
		expect(result.files).toBe(2);
		expect(result.bytes).toBeGreaterThan(0);
		expect(readdirSync(result.dir).sort()).toEqual([
			"files",
			"manifest.json",
			"ocicat.db",
			"secret.key",
		]);
		expect(await note(join(result.dir, "ocicat.db"))).toBe("before");
		expect(readFileSync(join(result.dir, "secret.key"), "utf8")).toBe(
			"original-key",
		);
		expect(statSync(join(result.dir, "secret.key")).mode & 0o777).toBe(0o600);
		const copied = join(result.dir, "files", "ab");
		expect(
			readFileSync(
				join(copied, "ab000000-0000-4000-8000-000000000001"),
				"utf8",
			),
		).toBe("one");
		expect(
			statSync(join(copied, "ab000000-0000-4000-8000-000000000002")).mode &
				0o777,
		).toBe(0o640);
		const manifest = JSON.parse(
			readFileSync(join(result.dir, "manifest.json"), "utf8"),
		);
		const tags = knownMigrationTags();
		expect(manifest).toEqual({
			version: expect.any(String),
			schema: tags[tags.length - 1],
			createdAt: new Date(T0).toISOString(),
			s3: false,
			secretKey: true,
			attachments: { count: 2, bytes: 6 },
			module: false,
		});
		// The copy is a plain database: no WAL beside it, nothing left half-made.
		expect(existsSync(join(result.dir, "ocicat.db-wal"))).toBe(false);
		expect(
			readdirSync(join(config.dataDir, "backups")).filter((n) =>
				n.includes("partial"),
			),
		).toEqual([]);
	});

	it("takes a consistent copy while another process writes, including what is only in the WAL", async () => {
		const config = await installation();
		const file = live(config, "ocicat.db");
		await sqlRun(config, "PRAGMA wal_checkpoint(TRUNCATE)");
		// A writer in another process that never checkpoints: its rows live in the WAL.
		const writer = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`
import { createClient } from "@libsql/client";
const c = createClient({ url: process.argv[1], timeout: 5000 });
await c.execute("PRAGMA busy_timeout = 5000");
await c.execute("PRAGMA wal_autocheckpoint = 0");
let i = 0;
for (; i < 200; i++) await c.execute({ sql: "INSERT INTO instance_settings (key, value) VALUES (?, 'x')", args: ["w" + i] });
console.log("ready");
for (;;) { await c.execute({ sql: "INSERT INTO instance_settings (key, value) VALUES (?, 'x')", args: ["w" + i++] }); }
`,
				`file:${file}`,
			],
			{ cwd: serverRoot, stdio: ["ignore", "pipe", "pipe"] },
		);
		children.push(writer);
		await new Promise<void>((resolve, reject) => {
			writer.stdout?.on("data", (d: Buffer) => {
				if (d.toString().includes("ready")) resolve();
			});
			writer.stderr?.on("data", (d: Buffer) => reject(new Error(d.toString())));
			writer.on("exit", () => reject(new Error("writer exited")));
		});
		expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
		// A plain copy of the main file misses what is still in the WAL.
		const naive = join(config.dataDir, "naive.db");
		copyFileSync(file, naive);
		const inMain = await query(
			naive,
			"SELECT count(*) AS n FROM instance_settings WHERE key LIKE 'w%'",
		);
		expect(Number(inMain[0]?.n)).toBeLessThan(200);

		const result = await createBackup(config, { now: T0 });
		writer.kill("SIGKILL");
		const copy = join(result.dir, "ocicat.db");
		const rows = await query(
			copy,
			"SELECT count(*) AS n FROM instance_settings WHERE key LIKE 'w%'",
		);
		expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(200);
		expect(
			(await query(copy, "PRAGMA integrity_check"))[0]?.integrity_check,
		).toBe("ok");
	});

	it("keeps the 7 newest full backups and never touches the pre-migration files", async () => {
		const config = await installation();
		const backups = join(config.dataDir, "backups");
		mkdirSync(backups, { recursive: true });
		const pre = [
			"ocicat-20250101-000000-pre-0008_x.db",
			"ocicat-20250102-000000-pre-0009_y.db",
		];
		for (const f of pre) writeFileSync(join(backups, f), "pre");
		const dirs: string[] = [];
		for (let i = 0; i < 8; i++)
			dirs.push((await createBackup(config, { now: T0 + i * MIN })).dir);
		const left = readdirSync(backups).sort();
		expect(left).toEqual(
			[...pre, ...dirs.slice(1).map((d) => d.slice(backups.length + 1))].sort(),
		);
		expect(existsSync(dirs[0] as string)).toBe(false);
	});

	it("never prunes the copy just made, even when the clock was once ahead (and says so)", async () => {
		const config = await installation();
		const backups = live(config, "backups");
		const future = Array.from({ length: 7 }, (_, i) => `20991231-00000${i}`);
		for (const name of future)
			mkdirSync(join(backups, name), { recursive: true });
		const result = await createBackup(config, { now: T0 });
		expect(existsSync(result.dir)).toBe(true);
		const left = readdirSync(backups).sort();
		expect(left).toHaveLength(7);
		expect(left).toContain("20261115-100000");
		expect(left).not.toContain(future[0]);
		expect(result.warnings.join("\n")).toMatch(/dated after/);
	});

	it("removes half-made backups and restores older than 24 h left by a killed run, one line each", async () => {
		const config = await installation();
		const backups = live(config, "backups");
		const old = new Date(T0 - 25 * 3600_000);
		const recent = new Date(T0 - 3600_000);
		const make = (path: string, at: Date) => {
			mkdirSync(path, { recursive: true });
			writeFileSync(join(path, "x"), "x");
			utimesSync(path, at, at);
		};
		make(join(backups, "20250101-000000.partial"), old);
		make(join(backups, "20261115-090000.partial"), recent);
		make(live(config, ".restore-20250101-000000"), old);
		make(live(config, ".restore-20261115-090000"), recent);
		const result = await createBackup(config, { now: T0 });
		expect(existsSync(join(backups, "20250101-000000.partial"))).toBe(false);
		expect(existsSync(live(config, ".restore-20250101-000000"))).toBe(false);
		expect(existsSync(join(backups, "20261115-090000.partial"))).toBe(true);
		expect(existsSync(live(config, ".restore-20261115-090000"))).toBe(true);
		const lines = result.warnings.filter((w) => /half-(made|done)/.test(w));
		expect(lines).toHaveLength(2);
		expect(lines.join("\n")).toContain("20250101-000000.partial");
		expect(lines.join("\n")).toContain(".restore-20250101-000000");
	});

	it("refuses when database + files + 512 MiB do not fit, and leaves nothing behind", async () => {
		const config = await installation();
		const err = await createBackup(config, {
			now: T0,
			freeBytes: async () => 512 * 1024 * 1024,
		}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(BackupError);
		expect((err as Error).message).toMatch(/^Not enough space for the backup/);
		expect(readdirSync(live(config, "backups"))).toEqual([]);
	});

	it("a failure after copying removes the half-made backup", async () => {
		const config = await installation();
		mkdirSync(live(config, "backups", "20261115-100000"), { recursive: true });
		writeFileSync(live(config, "backups", "20261115-100000", "x"), "other");
		await expect(createBackup(config, { now: T0 })).rejects.toThrow(
			BackupError,
		);
		expect(readdirSync(live(config, "backups"))).toEqual(["20261115-100000"]);
		expect(readdirSync(live(config, "backups", "20261115-100000"))).toEqual([
			"x",
		]);
	});

	it("with S3 copies the database and the key but no files, even if a files/ is on disk", async () => {
		const config = await installation({
			s3: {
				endpoint: "https://s3.example.com",
				bucket: "ocicat-files",
				region: "auto",
				accessKeyId: "AKIA",
				secretAccessKey: "secret",
				prefix: "ocicat/",
				pathStyle: true,
			},
		});
		const result = await createBackup(config, { now: T0 });
		expect(result.s3).toBe(true);
		expect(result.files).toBe(0);
		expect(readdirSync(result.dir).sort()).toEqual([
			"manifest.json",
			"ocicat.db",
			"secret.key",
		]);
		const manifest = JSON.parse(
			readFileSync(join(result.dir, "manifest.json"), "utf8"),
		);
		expect(manifest.s3).toBe(true);
		// Not in the copy, so nothing to count: restore skips the check.
		expect(manifest.attachments).toBeNull();
	});

	it("without secret.key says so in the result and the manifest", async () => {
		const config = await installation();
		rmSync(secretKeyPath(config));
		const result = await createBackup(config, { now: T0 });
		expect(result.secretKey).toBe(false);
		expect(existsSync(join(result.dir, "secret.key"))).toBe(false);
		const manifest = JSON.parse(
			readFileSync(join(result.dir, "manifest.json"), "utf8"),
		);
		expect(manifest.secretKey).toBe(false);
	});

	it("refuses when there is no database, without creating anything", async () => {
		const config = sqliteAt();
		await expect(createBackup(config, { now: T0 })).rejects.toThrow(
			/There is no database/,
		);
		expect(existsSync(config.dataDir)).toBe(false);
	});
});

describe("restoreBackup", () => {
	/** Backs up, then changes everything the backup holds. */
	async function changedAfterBackup() {
		const source = await installation();
		const backup = await createBackup(source, { now: T0 });
		// The live data is a separate directory this process never opens: a
		// libsql connection lingers after close() and may checkpoint, remove or
		// remap the -wal/-shm whenever it is collected.
		const config = sqliteAt();
		mkdirSync(live(config, "backups"), { recursive: true });
		writeFileSync(
			live(config, "backups", "ocicat-20250101-000000-pre-x.db"),
			"pre",
		);
		copyFileSync(join(backup.dir, "ocicat.db"), live(config, "ocicat.db"));
		writeFileSync(secretKeyPath(config), "new-key", { mode: 0o600 });
		cpSync(join(backup.dir, "files"), live(config, "files"), {
			recursive: true,
		});
		writeFileSync(
			live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
			"changed",
		);
		writeFileSync(
			live(config, "files", "ab", "ab000000-0000-4000-8000-000000000003"),
			"new",
		);
		// A server that wrote in WAL mode and was killed: the change is only in
		// ocicat.db-wal, and ocicat.db-shm sits beside it.
		sqlInChild(live(config, "ocicat.db"), [
			"PRAGMA journal_mode = WAL",
			"PRAGMA wal_autocheckpoint = 0",
			"UPDATE instance_settings SET value = 'after' WHERE key = 'note'",
		]);
		expect(statSync(live(config, "ocicat.db-wal")).size).toBeGreaterThan(0);
		expect(existsSync(live(config, "ocicat.db-shm"))).toBe(true);
		return { config, backup };
	}

	function snapshot(dir: string): Record<string, string> {
		const out: Record<string, string> = {};
		const walk = (d: string, rel: string) => {
			for (const e of readdirSync(d, { withFileTypes: true })) {
				const p = join(d, e.name);
				const r = rel ? `${rel}/${e.name}` : e.name;
				if (e.isDirectory()) walk(p, r);
				else out[r] = readFileSync(p).toString("base64");
			}
		};
		walk(dir, "");
		return out;
	}

	it("refuses while the server's heartbeat is fresh", async () => {
		const { config, backup } = await changedAfterBackup();
		const beat = live(config, HEARTBEAT_FILE);
		writeFileSync(beat, "");
		utimesSync(beat, new Date(T0 + 5 * MIN), new Date(T0 + 5 * MIN));
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 + 5 * MIN + 29_000 }),
		).rejects.toThrow(
			"Stop Ocicat before restoring: docker compose stop ocicat",
		);
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("a server started while the copy was being staged stops the restore before the swap", async () => {
		const { config, backup } = await changedAfterBackup();
		const before = snapshot(config.dataDir);
		const beat = live(config, HEARTBEAT_FILE);
		const err = await restoreBackup(config, backup.dir, {
			now: T0,
			// Called after the first check and before staging: Ocicat starts now.
			freeBytes: async () => {
				writeFileSync(beat, "");
				utimesSync(beat, new Date(T0), new Date(T0));
				return Number.POSITIVE_INFINITY;
			},
		}).catch((e: unknown) => e);
		expect((err as Error).message).toBe(
			"Stop Ocicat before restoring: docker compose stop ocicat",
		);
		rmSync(beat);
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("a volume that cannot report free space is a warning, not a refusal", async () => {
		const { config, backup } = await changedAfterBackup();
		const { warnings } = await restoreBackup(config, backup.dir, {
			now: T0,
			freeBytes: async () => {
				throw Object.assign(new Error("nope"), { code: "ENOSYS" });
			},
		});
		expect(warnings).toEqual([expect.stringMatching(/ENOSYS/)]);
		expect(await note(live(config, "ocicat.db"))).toBe("before");
	});

	it("after the server stopped, brings the data back and keeps what was there aside", async () => {
		const { config, backup } = await changedAfterBackup();
		const beat = live(config, HEARTBEAT_FILE);
		writeFileSync(beat, "");
		utimesSync(beat, new Date(T0), new Date(T0));
		chmodSync(join(backup.dir, "secret.key"), 0o644); // the restored key is 600 anyway
		const { previous } = await restoreBackup(config, backup.dir, {
			now: T0 + 31_000,
		});
		expect(previous).toBe(
			join(config.dataDir, "before-restore-20261115-100031"),
		);
		// The data is back.
		expect(await note(live(config, "ocicat.db"))).toBe("before");
		expect(readFileSync(secretKeyPath(config), "utf8")).toBe("original-key");
		expect(statSync(secretKeyPath(config)).mode & 0o777).toBe(0o600);
		expect(readdirSync(live(config, "files", "ab")).sort()).toEqual([
			"ab000000-0000-4000-8000-000000000001",
			"ab000000-0000-4000-8000-000000000002",
		]);
		expect(
			readFileSync(
				live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
				"utf8",
			),
		).toBe("one");
		expect(existsSync(live(config, "ocicat.db-wal"))).toBe(false);
		expect(existsSync(live(config, "ocicat.db-shm"))).toBe(false);
		// What was there is aside, whole: its WAL went with it, change included.
		const aside = previous as string;
		expect(readdirSync(aside).sort()).toEqual([
			"files",
			"ocicat.db",
			"ocicat.db-shm",
			"ocicat.db-wal",
			"secret.key",
		]);
		expect(await note(join(aside, "ocicat.db"))).toBe("after");
		expect(readFileSync(join(aside, "secret.key"), "utf8")).toBe("new-key");
		expect(readdirSync(join(aside, "files", "ab")).sort()).toHaveLength(3);
		// backups/ untouched, no staging left behind.
		expect(readdirSync(live(config, "backups"))).toEqual([
			"ocicat-20250101-000000-pre-x.db",
		]);
		expect(
			readdirSync(config.dataDir).filter((n) => n.startsWith(".restore")),
		).toEqual([]);
		// The restored database opens and migrates nothing.
		const reopened = await openDatabase(
			testConfig({ dataDir: config.dataDir }),
		);
		await reopened.close();
	});

	it("sets the data directory's mark aside with the rest: the next boot writes it for the restored database", async () => {
		const { config, backup } = await changedAfterBackup();
		writeFileSync(
			live(config, "database.json"),
			JSON.stringify({ dialect: "sqlite", installationId: "from-before" }),
		);
		const result = await restoreBackup(config, backup.dir, { now: T0 + MIN });
		expect(existsSync(live(config, "database.json"))).toBe(false);
		expect(
			readdirSync(result.previous as string).includes("database.json"),
		).toBe(true);
	});

	it("restores into an empty data directory (a new machine)", async () => {
		const { backup } = await changedAfterBackup();
		const target = sqliteAt();
		const { previous } = await restoreBackup(target, backup.dir, { now: T0 });
		expect(previous).toBeNull();
		expect(await note(live(target, "ocicat.db"))).toBe("before");
		expect(readFileSync(secretKeyPath(target), "utf8")).toBe("original-key");
	});

	it("refuses a backup from a newer Ocicat and touches nothing", async () => {
		const { config, backup } = await changedAfterBackup();
		const manifestFile = join(backup.dir, "manifest.json");
		const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
		writeFileSync(
			manifestFile,
			JSON.stringify({ ...manifest, schema: "9999_future" }),
		);
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow("This backup comes from a newer version of Ocicat");
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("refuses a database whose migrations this version does not know, even if the manifest says otherwise", async () => {
		const { config, backup } = await changedAfterBackup();
		const c = createClient(dbUrl(join(backup.dir, "ocicat.db")));
		await c.execute(
			"INSERT INTO __ocicat_migrations (tag, applied_at) VALUES ('9999_future', 0)",
		);
		c.close();
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow("This backup comes from a newer version of Ocicat");
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("refuses a damaged copy before touching the live data", async () => {
		const { config, backup } = await changedAfterBackup();
		writeFileSync(
			join(backup.dir, "ocicat.db"),
			"this is not a database".repeat(200),
		);
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow(/is damaged/);
		expect(snapshot(config.dataDir)).toEqual(before);
		expect(
			readdirSync(config.dataDir).filter((n) => n.startsWith(".")),
		).toEqual([]);
	});

	it("refuses a copy whose manifest says it holds secret.key when the file is missing", async () => {
		const { config, backup } = await changedAfterBackup();
		rmSync(join(backup.dir, "secret.key"));
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow(/incomplete: secret\.key/);
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("refuses a disk copy that lost an attachment, or all of files/, and touches nothing", async () => {
		const { config, backup } = await changedAfterBackup();
		const before = snapshot(config.dataDir);
		rmSync(
			join(backup.dir, "files", "ab", "ab000000-0000-4000-8000-000000000002"),
		);
		const err = await restoreBackup(config, backup.dir, { now: T0 }).catch(
			(e: unknown) => e,
		);
		expect(err).toBeInstanceOf(BackupError);
		expect((err as Error).message).toMatch(/incomplete/);
		expect((err as Error).message).toMatch(/1 file.*2/);
		expect((err as Error).message).toMatch(/The current data was not touched/);
		expect(snapshot(config.dataDir)).toEqual(before);
		rmSync(join(backup.dir, "files"), { recursive: true });
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow(/incomplete/);
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("refuses a disk copy whose attachment changed size", async () => {
		const { config, backup } = await changedAfterBackup();
		writeFileSync(
			join(backup.dir, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
			"u",
		);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow(/incomplete/);
	});

	it("accepts an older manifest without the attachment count, with a warning", async () => {
		const { config, backup } = await changedAfterBackup();
		const file = join(backup.dir, "manifest.json");
		const { attachments: _, ...older } = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify(older));
		const { warnings } = await restoreBackup(config, backup.dir, { now: T0 });
		expect(warnings.join("\n")).toMatch(/does not say how many attachments/);
		expect(await note(live(config, "ocicat.db"))).toBe("before");
	});

	it("a server migrating holds restore off for up to 6 hours, and says how to get past a dead one", async () => {
		const { config, backup } = await changedAfterBackup();
		const beat = live(config, HEARTBEAT_FILE);
		writeFileSync(beat, JSON.stringify({ at: "x", migrating: true }));
		const at = (ms: number) => utimesSync(beat, new Date(ms), new Date(ms));
		at(T0);
		const before = snapshot(config.dataDir);
		const err = await restoreBackup(config, backup.dir, {
			now: T0 + 5 * 3600_000,
		}).catch((e: unknown) => e);
		expect((err as Error).message).toMatch(/migrating/);
		expect((err as Error).message).toContain(beat);
		expect(snapshot(config.dataDir)).toEqual(before);
		// An ordinary heartbeat that old is stale; a migrating one after 6 h too.
		await restoreBackup(config, backup.dir, { now: T0 + 6 * 3600_000 + 1 });
		expect(await note(live(config, "ocicat.db"))).toBe("before");
	});

	it("marks the data directory while swapping and clears the mark after the swap or the undo", async () => {
		const { config, backup } = await changedAfterBackup();
		const marker = live(config, RESTORE_MARKER);
		const states: (RestoreMark | null)[] = [];
		const watching = async (from: string, to: string) => {
			states.push(
				existsSync(marker) ? JSON.parse(readFileSync(marker, "utf8")) : null,
			);
			await rename(from, to);
		};
		await restoreBackup(config, backup.dir, { now: T0, rename: watching });
		// There before the first move, and rewritten after each one.
		const aside = join(config.dataDir, "before-restore-20261115-100000");
		expect(states[0]).toEqual({
			previous: aside,
			staging: join(config.dataDir, ".restore-20261115-100000"),
			aside: [],
			placed: [],
		});
		const live5 = [
			"ocicat.db",
			"ocicat.db-wal",
			"ocicat.db-shm",
			"secret.key",
			"files",
		];
		expect(states[5]).toMatchObject({ aside: live5, placed: [] });
		expect(states[6]).toMatchObject({
			aside: live5,
			placed: [expect.any(String)],
		});
		expect(existsSync(marker)).toBe(false);

		// A swap that fails and is undone clears it too.
		const again = await changedAfterBackup();
		let staged = 0;
		await expect(
			restoreBackup(again.config, again.backup.dir, {
				now: T0,
				rename: async (from, to) => {
					if (from.includes(".restore-") && ++staged === 2)
						throw new Error("EIO: simulated");
					await rename(from, to);
				},
			}),
		).rejects.toThrow(/is as it was/);
		expect(existsSync(live(again.config, RESTORE_MARKER))).toBe(false);
	});

	it("an interrupted swap leaves the mark: the server refuses to start and restore refuses to run", async () => {
		const { config, backup } = await changedAfterBackup();
		const marker = live(config, RESTORE_MARKER);
		// Every move after the first fails, the undo included: stuck half-way.
		let moves = 0;
		await expect(
			restoreBackup(config, backup.dir, {
				now: T0,
				rename: async (from, to) => {
					if (++moves > 1) throw new Error("EIO: simulated");
					await rename(from, to);
				},
			}),
		).rejects.toThrow(/Delete nothing/);
		expect(existsSync(marker)).toBe(true);
		const boot = await openDatabase(
			testConfig({ dataDir: config.dataDir }),
		).catch((e: unknown) => e);
		expect(boot).toBeInstanceOf(BootError);
		const message = (boot as Error).message;
		expect(message).toMatch(/restore was interrupted/);
		expect(message).toContain(
			join(config.dataDir, "before-restore-20261115-100000"),
		);
		expect(message).toContain(join(config.dataDir, ".restore-20261115-100000"));
		expect(message).toContain(marker);
		// ocicat.db went aside before the failure: nothing was created in its place.
		expect(existsSync(live(config, "ocicat.db"))).toBe(false);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 + 60_000 }),
		).rejects.toThrow(/restore was interrupted/);
	});

	it("restore also removes a stale half-made restore; with a restore marker, backup refuses and keeps it", async () => {
		const { config, backup } = await changedAfterBackup();
		const old = new Date(T0 - 25 * 3600_000);
		const stale = live(config, ".restore-20250101-000000");
		mkdirSync(stale);
		utimesSync(stale, old, old);
		const { warnings } = await restoreBackup(config, backup.dir, { now: T0 });
		expect(existsSync(stale)).toBe(false);
		expect(warnings.join("\n")).toContain(".restore-20250101-000000");

		const other = await changedAfterBackup();
		const kept = live(other.config, ".restore-20250101-000000");
		mkdirSync(kept);
		utimesSync(kept, old, old);
		writeFileSync(live(other.config, RESTORE_MARKER), "{}");
		await expect(createBackup(other.config, { now: T0 })).rejects.toThrow(
			/restore was interrupted/,
		);
		expect(existsSync(kept)).toBe(true);
	});

	it("refuses a folder that is not a backup", async () => {
		const { config } = await changedAfterBackup();
		await expect(
			restoreBackup(config, live(config, "files"), { now: T0 }),
		).rejects.toThrow(/is not an Ocicat backup/);
	});

	it("a -wal or -shm that SQLite deletes while the swap runs counts as moved", async () => {
		// SQLite deletes them when the last connection to the database closes: a backup of
		// another process that ends, or a libsql connection of this one collected late.
		const { config, backup } = await changedAfterBackup();
		const vanishing = async (from: string, to: string) => {
			if (from === live(config, "ocicat.db-wal")) rmSync(from);
			if (from === live(config, "ocicat.db-shm")) rmSync(from);
			await rename(from, to);
		};
		const result = await restoreBackup(config, backup.dir, {
			now: T0,
			rename: vanishing,
		});
		expect(await note(live(config, "ocicat.db"))).toBe("before");
		const aside = readdirSync(result.previous ?? "");
		expect(aside).toContain("ocicat.db");
		expect(aside).not.toContain("ocicat.db-wal");
		expect(existsSync(live(config, RESTORE_MARKER))).toBe(false);
	});

	it("a database file that is gone in the middle of the swap still fails and is undone", async () => {
		const { config, backup } = await changedAfterBackup();
		const vanishing = async (from: string, to: string) => {
			if (from === live(config, "secret.key")) rmSync(from);
			await rename(from, to);
		};
		await expect(
			restoreBackup(config, backup.dir, { now: T0, rename: vanishing }),
		).rejects.toThrow(/The current data is as it was/);
		expect(await note(live(config, "ocicat.db"))).toBe("after");
	});

	it("a failure in the middle of the swap puts the live data back as it was", async () => {
		const { config, backup } = await changedAfterBackup();
		const before = snapshot(config.dataDir);
		let staged = 0;
		const failing = async (from: string, to: string) => {
			// Every live item went aside and one restored item is in place: the second fails.
			if (from.includes(".restore-") && ++staged === 2)
				throw new Error("EIO: simulated");
			await rename(from, to);
		};
		await expect(
			restoreBackup(config, backup.dir, { now: T0, rename: failing }),
		).rejects.toThrow(/The current data is as it was/);
		expect(snapshot(config.dataDir)).toEqual(before);
		expect(
			readdirSync(config.dataDir).filter(
				(n) => n.startsWith(".restore") || n.startsWith("before-restore"),
			),
		).toEqual([]);
	});

	it("a backup without secret.key leaves no key; the next start creates one and pauses the webhooks", async () => {
		const config = await installation();
		const agentId = "agent-1";
		await sqlRun(
			config,
			`INSERT INTO users (id, kind, email, name, locale, theme, is_instance_admin, created_at) VALUES ('${agentId}', 'agent', NULL, 'Bot', 'es', 'system', 0, 0)`,
		);
		await sqlRun(
			config,
			`INSERT INTO agent_webhooks (user_id, url, secret_enc) VALUES ('${agentId}', 'https://agent.example.com/hook', 'v1:cipher:withanotherkey')`,
		);
		rmSync(secretKeyPath(config));
		const backup = await createBackup(config, { now: T0 });
		writeFileSync(secretKeyPath(config), "key-that-came-later");
		await restoreBackup(config, backup.dir, { now: T0 });
		expect(existsSync(secretKeyPath(config))).toBe(false);

		// What main.ts does on the next start.
		const full = testConfig({ dataDir: config.dataDir });
		const { db, close } = await openDatabase(full);
		try {
			const keyExisted = existsSync(secretKeyPath(full));
			const ctx = buildCtx(full, { db, dialect: "sqlite" });
			const lines: string[] = [];
			expect(await guardSecretKey(ctx, keyExisted, (l) => lines.push(l))).toBe(
				1,
			);
			expect(lines.join("\n")).toMatch(/secret\.key/);
			const hooks = await db.select().from(agentWebhooks);
			expect(hooks[0]?.pausedReason).toBe("secret");
			expect(existsSync(secretKeyPath(full))).toBe(true);
		} finally {
			await close();
		}
	});
});

const PG_DATABASE = {
	dialect: "postgres",
	url: "postgres://ocicat:s3cr3t@db.internal:5432/ocicat",
	pool: 10,
} as const;

/** A PostgreSQL installation's data directory: secret.key and two attachments. */
function pgInstallation(overrides: Partial<CliConfig> = {}): CliConfig {
	const config: CliConfig = {
		...sqliteAt(),
		database: PG_DATABASE,
		...overrides,
	};
	mkdirSync(live(config, "files", "ab"), { recursive: true });
	writeFileSync(secretKeyPath(config), "original-key", { mode: 0o600 });
	writeFileSync(
		live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
		"one",
	);
	writeFileSync(
		live(config, "files", "ab", "ab000000-0000-4000-8000-000000000002"),
		"two",
	);
	return config;
}

const S3 = {
	endpoint: "https://s3.example.com",
	bucket: "ocicat-files",
	region: "auto",
	accessKeyId: "AKIA",
	secretAccessKey: "secret",
	prefix: "ocicat/",
	pathStyle: true,
};

describe("files-only backups (--files-only)", () => {
	it("copy secret.key and files/ with an E1 manifest that says filesOnly, the dialect and no schema", async () => {
		const config = pgInstallation();
		const result = await createBackup(config, { now: T0, filesOnly: true });
		expect(result.dir).toBe(live(config, "backups", "20261115-100000"));
		expect(result.files).toBe(2);
		expect(result.secretKey).toBe(true);
		expect(readdirSync(result.dir).sort()).toEqual([
			"files",
			"manifest.json",
			"secret.key",
		]);
		expect(statSync(join(result.dir, "secret.key")).mode & 0o777).toBe(0o600);
		expect(
			JSON.parse(readFileSync(join(result.dir, "manifest.json"), "utf8")),
		).toEqual({
			version: expect.any(String),
			schema: null,
			createdAt: new Date(T0).toISOString(),
			s3: false,
			secretKey: true,
			attachments: { count: 2, bytes: 6 },
			module: false,
			filesOnly: true,
			database: "postgres",
		});
	});

	it("with S3 hold only secret.key and the manifest", async () => {
		const config = pgInstallation({ s3: S3 });
		const result = await createBackup(config, { now: T0, filesOnly: true });
		expect(readdirSync(result.dir).sort()).toEqual([
			"manifest.json",
			"secret.key",
		]);
		const manifest = JSON.parse(
			readFileSync(join(result.dir, "manifest.json"), "utf8"),
		);
		expect(manifest).toMatchObject({ s3: true, attachments: null });
	});

	it("a full backup on PostgreSQL is refused: the database is copied with pg_dump", async () => {
		const config = pgInstallation();
		await expect(createBackup(config, { now: T0 })).rejects.toThrow(/pg_dump/);
		expect(existsSync(live(config, "backups"))).toBe(false);
	});

	it("refuse a data directory that does not exist, without creating it", async () => {
		const config: CliConfig = { ...sqliteAt(), database: PG_DATABASE };
		await expect(
			createBackup(config, { now: T0, filesOnly: true }),
		).rejects.toThrow(/OCICAT_DATA_DIR/);
		expect(existsSync(config.dataDir)).toBe(false);
	});

	it("are kept apart from full ones: 7 of each, so files-only copies never push out a full one", async () => {
		const config = await installation();
		const backups = live(config, "backups");
		const full: string[] = [];
		const files: string[] = [];
		for (let i = 0; i < 8; i++)
			full.push((await createBackup(config, { now: T0 + i * MIN })).dir);
		for (let i = 8; i < 16; i++)
			files.push(
				(await createBackup(config, { now: T0 + i * MIN, filesOnly: true }))
					.dir,
			);
		const left = readdirSync(backups).sort();
		expect(left).toEqual(
			[...full.slice(1), ...files.slice(1)]
				.map((d) => d.slice(backups.length + 1))
				.sort(),
		);
	});

	it("restore puts back secret.key and files/ only, and leaves the database alone", async () => {
		const config = await installation();
		const backup = await createBackup(config, { now: T0, filesOnly: true });
		await sqlRun(
			config,
			"UPDATE instance_settings SET value = 'after' WHERE key = 'note'",
		);
		writeFileSync(secretKeyPath(config), "new-key");
		writeFileSync(
			live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
			"changed",
		);
		const result = await restoreBackup(config, backup.dir, {
			now: T0 + MIN,
			filesOnly: true,
		});
		expect(result.manifest.filesOnly).toBe(true);
		expect(readFileSync(secretKeyPath(config), "utf8")).toBe("original-key");
		expect(
			readFileSync(
				live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
				"utf8",
			),
		).toBe("one");
		expect(await note(live(config, "ocicat.db"))).toBe("after");
		expect(result.previous).toBe(
			live(config, "before-restore-20261115-100100"),
		);
		expect(readdirSync(result.previous as string).sort()).toEqual([
			"files",
			"secret.key",
		]);
		expect(existsSync(live(config, RESTORE_MARKER))).toBe(false);
	});

	it("restore of a copy made without secret.key keeps the live key (the database stays encrypted with it)", async () => {
		const config = pgInstallation();
		rmSync(secretKeyPath(config));
		const backup = await createBackup(config, { now: T0, filesOnly: true });
		expect(backup.secretKey).toBe(false);
		writeFileSync(secretKeyPath(config), "live-key", { mode: 0o600 });
		writeFileSync(
			live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
			"changed",
		);
		const result = await restoreBackup(config, backup.dir, {
			now: T0 + MIN,
			filesOnly: true,
		});
		expect(readFileSync(secretKeyPath(config), "utf8")).toBe("live-key");
		expect(
			readFileSync(
				live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
				"utf8",
			),
		).toBe("one");
		expect(readdirSync(result.previous as string)).toEqual(["files"]);
		expect(result.warnings.join(" ")).toContain("secret.key");
	});

	it("restore refuses while the server's heartbeat is fresh", async () => {
		const config = pgInstallation();
		const backup = await createBackup(config, { now: T0, filesOnly: true });
		writeFileSync(live(config, HEARTBEAT_FILE), "");
		await expect(
			restoreBackup(config, backup.dir, { now: Date.now(), filesOnly: true }),
		).rejects.toThrow("Stop Ocicat before restoring");
	});

	it("restore refuses a copy that lost an attachment or secret.key, and touches nothing", async () => {
		const config = pgInstallation();
		const backup = await createBackup(config, { now: T0, filesOnly: true });
		rmSync(
			join(backup.dir, "files", "ab", "ab000000-0000-4000-8000-000000000002"),
		);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 + MIN, filesOnly: true }),
		).rejects.toThrow(/incomplete/);
		const other = await createBackup(config, {
			now: T0 + MIN,
			filesOnly: true,
		});
		rmSync(join(other.dir, "secret.key"));
		await expect(
			restoreBackup(config, other.dir, { now: T0 + 2 * MIN, filesOnly: true }),
		).rejects.toThrow(/secret\.key/);
		expect(readdirSync(config.dataDir).sort()).toEqual([
			"backups",
			"files",
			"secret.key",
		]);
	});

	it("a full restore refuses a files-only copy, and a files-only restore a full copy", async () => {
		const config = await installation();
		const filesOnly = await createBackup(config, { now: T0, filesOnly: true });
		const full = await createBackup(config, { now: T0 + MIN });
		await expect(
			restoreBackup(config, filesOnly.dir, { now: T0 + 2 * MIN }),
		).rejects.toThrow(/--files-only/);
		await expect(
			restoreBackup(config, full.dir, { now: T0 + 2 * MIN, filesOnly: true }),
		).rejects.toThrow(/full backup/);
	});

	it("a manifest without a schema that does not say filesOnly is damaged", async () => {
		const config = await installation();
		const backup = await createBackup(config, { now: T0 });
		const file = join(backup.dir, "manifest.json");
		const manifest = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify({ ...manifest, schema: null }));
		await expect(
			restoreBackup(config, backup.dir, { now: T0 + MIN }),
		).rejects.toThrow(/damaged/);
	});
});

describe("startHeartbeat", () => {
	it("writes the file at once, refreshes it and removes it when stopped", async () => {
		const config = await installation();
		const beat = live(config, HEARTBEAT_FILE);
		const hb = startHeartbeat(config.dataDir, { everyMs: 20 });
		try {
			expect(existsSync(beat)).toBe(true);
			const old = new Date(Date.now() - 3600_000);
			utimesSync(beat, old, old);
			await vi.waitFor(() =>
				expect(statSync(beat).mtimeMs).toBeGreaterThan(old.getTime() + 1000),
			);
		} finally {
			hb.stop();
		}
		expect(existsSync(beat)).toBe(false);
	});

	it("says when the server is migrating, in the file and on every beat", async () => {
		const config = await installation();
		const beat = live(config, HEARTBEAT_FILE);
		const hb = startHeartbeat(config.dataDir, { everyMs: 20 });
		try {
			expect(JSON.parse(readFileSync(beat, "utf8")).migrating).toBe(false);
			hb.setMigrating(true);
			expect(JSON.parse(readFileSync(beat, "utf8")).migrating).toBe(true);
			// A later beat (the file is fresh again) still says so.
			const old = new Date(Date.now() - 3600_000);
			utimesSync(beat, old, old);
			await vi.waitFor(() =>
				expect(statSync(beat).mtimeMs).toBeGreaterThan(old.getTime() + 1000),
			);
			expect(JSON.parse(readFileSync(beat, "utf8")).migrating).toBe(true);
			hb.setMigrating(false);
			expect(JSON.parse(readFileSync(beat, "utf8")).migrating).toBe(false);
		} finally {
			hb.stop();
		}
	});

	it("a heartbeat that cannot be written warns once and does not throw", async () => {
		const config = await installation();
		const lines: string[] = [];
		let attempts = 0;
		const hb = startHeartbeat(config.dataDir, {
			everyMs: 10,
			warn: (l) => lines.push(l),
			write: () => {
				attempts++;
				throw Object.assign(new Error("read-only"), { code: "EROFS" });
			},
		});
		try {
			await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(3));
		} finally {
			hb.stop();
		}
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("EROFS");
	});

	it("a directory where the file should go is a write that fails, warned once", async () => {
		const config = await installation();
		const lines: string[] = [];
		mkdirSync(live(config, HEARTBEAT_FILE));
		const hb = startHeartbeat(config.dataDir, {
			everyMs: 10_000,
			warn: (l) => lines.push(l),
		});
		hb.setMigrating(true);
		hb.stop();
		expect(lines).toHaveLength(1);
	});
});
