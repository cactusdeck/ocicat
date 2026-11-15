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
import { agentWebhooks, knownMigrationTags } from "@cactusdeck/pulso-core";
import { createClient } from "@libsql/client";
import { afterEach, describe, expect, it } from "vitest";
import {
	BackupError,
	createBackup,
	HEARTBEAT_FILE,
	restoreBackup,
	startHeartbeat,
} from "./backup";
import type { CliConfig } from "./config";
import { buildCtx, secretKeyPath } from "./ctx";
import { openDatabase } from "./db";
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
	const config: CliConfig = { dataDir: full.dataDir, s3: null, ...overrides };
	await (await openDatabase(full)).close();
	await sqlRun(
		config,
		"INSERT INTO instance_settings (key, value) VALUES ('note', 'antes')",
	);
	writeFileSync(secretKeyPath(config), "clave-original", { mode: 0o600 });
	chmodSync(secretKeyPath(config), 0o600);
	const files = join(config.dataDir, "files", "ab");
	mkdirSync(files, { recursive: true });
	writeFileSync(join(files, "ab000000-0000-4000-8000-000000000001"), "uno");
	writeFileSync(join(files, "ab000000-0000-4000-8000-000000000002"), "dos");
	chmodSync(join(files, "ab000000-0000-4000-8000-000000000002"), 0o640);
	return config;
}

function dbUrl(file: string) {
	return { url: `file:${file}` };
}

async function sqlRun(config: CliConfig, statement: string) {
	const c = createClient(dbUrl(join(config.dataDir, "pulso.db")));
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
			"pulso.db",
			"secret.key",
		]);
		expect(await note(join(result.dir, "pulso.db"))).toBe("antes");
		expect(readFileSync(join(result.dir, "secret.key"), "utf8")).toBe(
			"clave-original",
		);
		expect(statSync(join(result.dir, "secret.key")).mode & 0o777).toBe(0o600);
		const copied = join(result.dir, "files", "ab");
		expect(
			readFileSync(
				join(copied, "ab000000-0000-4000-8000-000000000001"),
				"utf8",
			),
		).toBe("uno");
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
		});
		// The copy is a plain database: no WAL beside it, nothing left half-made.
		expect(existsSync(join(result.dir, "pulso.db-wal"))).toBe(false);
		expect(
			readdirSync(join(config.dataDir, "backups")).filter((n) =>
				n.includes("partial"),
			),
		).toEqual([]);
	});

	it("takes a consistent copy while another process writes, including what is only in the WAL", async () => {
		const config = await installation();
		const file = live(config, "pulso.db");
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
		const copy = join(result.dir, "pulso.db");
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
			"pulso-20250101-000000-pre-0008_x.db",
			"pulso-20250102-000000-pre-0009_y.db",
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

	it("refuses when database + files + 512 MiB do not fit, and leaves nothing behind", async () => {
		const config = await installation();
		const err = await createBackup(config, {
			now: T0,
			freeBytes: async () => 512 * 1024 * 1024,
		}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(BackupError);
		expect((err as Error).message).toMatch(/^No hay espacio para la copia/);
		expect(readdirSync(live(config, "backups"))).toEqual([]);
	});

	it("a failure after copying removes the half-made backup", async () => {
		const config = await installation();
		mkdirSync(live(config, "backups", "20261115-100000"), { recursive: true });
		writeFileSync(live(config, "backups", "20261115-100000", "x"), "otra");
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
				bucket: "pulso-archivos",
				region: "auto",
				accessKeyId: "AKIA",
				secretAccessKey: "secreto",
				prefix: "pulso/",
				pathStyle: true,
			},
		});
		const result = await createBackup(config, { now: T0 });
		expect(result.s3).toBe(true);
		expect(result.files).toBe(0);
		expect(readdirSync(result.dir).sort()).toEqual([
			"manifest.json",
			"pulso.db",
			"secret.key",
		]);
		const manifest = JSON.parse(
			readFileSync(join(result.dir, "manifest.json"), "utf8"),
		);
		expect(manifest.s3).toBe(true);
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
		const config: CliConfig = { dataDir: testConfig().dataDir, s3: null };
		await expect(createBackup(config, { now: T0 })).rejects.toThrow(
			/No hay base de datos/,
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
		const config: CliConfig = { dataDir: testConfig().dataDir, s3: null };
		mkdirSync(live(config, "backups"), { recursive: true });
		writeFileSync(
			live(config, "backups", "pulso-20250101-000000-pre-x.db"),
			"pre",
		);
		copyFileSync(join(backup.dir, "pulso.db"), live(config, "pulso.db"));
		writeFileSync(secretKeyPath(config), "clave-nueva", { mode: 0o600 });
		cpSync(join(backup.dir, "files"), live(config, "files"), {
			recursive: true,
		});
		writeFileSync(
			live(config, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
			"cambiado",
		);
		writeFileSync(
			live(config, "files", "ab", "ab000000-0000-4000-8000-000000000003"),
			"nuevo",
		);
		// A server that wrote in WAL mode and was killed: the change is only in
		// pulso.db-wal, and pulso.db-shm sits beside it.
		sqlInChild(live(config, "pulso.db"), [
			"PRAGMA journal_mode = WAL",
			"PRAGMA wal_autocheckpoint = 0",
			"UPDATE instance_settings SET value = 'después' WHERE key = 'note'",
		]);
		expect(statSync(live(config, "pulso.db-wal")).size).toBeGreaterThan(0);
		expect(existsSync(live(config, "pulso.db-shm"))).toBe(true);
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
			"Detén Pulso antes de restaurar: docker compose stop pulso",
		);
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("a server started while the copy was being staged stops the restore before the swap", async () => {
		const { config, backup } = await changedAfterBackup();
		const before = snapshot(config.dataDir);
		const beat = live(config, HEARTBEAT_FILE);
		const err = await restoreBackup(config, backup.dir, {
			now: T0,
			// Called after the first check and before staging: Pulso starts now.
			freeBytes: async () => {
				writeFileSync(beat, "");
				utimesSync(beat, new Date(T0), new Date(T0));
				return Number.POSITIVE_INFINITY;
			},
		}).catch((e: unknown) => e);
		expect((err as Error).message).toBe(
			"Detén Pulso antes de restaurar: docker compose stop pulso",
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
		expect(await note(live(config, "pulso.db"))).toBe("antes");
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
		expect(await note(live(config, "pulso.db"))).toBe("antes");
		expect(readFileSync(secretKeyPath(config), "utf8")).toBe("clave-original");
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
		).toBe("uno");
		expect(existsSync(live(config, "pulso.db-wal"))).toBe(false);
		expect(existsSync(live(config, "pulso.db-shm"))).toBe(false);
		// What was there is aside, whole: its WAL went with it, change included.
		const aside = previous as string;
		expect(readdirSync(aside).sort()).toEqual([
			"files",
			"pulso.db",
			"pulso.db-shm",
			"pulso.db-wal",
			"secret.key",
		]);
		expect(await note(join(aside, "pulso.db"))).toBe("después");
		expect(readFileSync(join(aside, "secret.key"), "utf8")).toBe("clave-nueva");
		expect(readdirSync(join(aside, "files", "ab")).sort()).toHaveLength(3);
		// backups/ untouched, no staging left behind.
		expect(readdirSync(live(config, "backups"))).toEqual([
			"pulso-20250101-000000-pre-x.db",
		]);
		expect(
			readdirSync(config.dataDir).filter((n) => n.startsWith(".restore")),
		).toEqual([]);
		// The restored database opens and migrates nothing.
		const reopened = await openDatabase({
			...testConfig(),
			dataDir: config.dataDir,
		});
		await reopened.close();
	});

	it("restores into an empty data directory (a new machine)", async () => {
		const { backup } = await changedAfterBackup();
		const target: CliConfig = { dataDir: testConfig().dataDir, s3: null };
		const { previous } = await restoreBackup(target, backup.dir, { now: T0 });
		expect(previous).toBeNull();
		expect(await note(live(target, "pulso.db"))).toBe("antes");
		expect(readFileSync(secretKeyPath(target), "utf8")).toBe("clave-original");
	});

	it("refuses a backup from a newer Pulso and touches nothing", async () => {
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
		).rejects.toThrow("Esta copia es de una versión más nueva de Pulso");
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("refuses a database whose migrations this version does not know, even if the manifest says otherwise", async () => {
		const { config, backup } = await changedAfterBackup();
		const c = createClient(dbUrl(join(backup.dir, "pulso.db")));
		await c.execute(
			"INSERT INTO __pulso_migrations (tag, applied_at) VALUES ('9999_future', 0)",
		);
		c.close();
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow("Esta copia es de una versión más nueva de Pulso");
		expect(snapshot(config.dataDir)).toEqual(before);
	});

	it("refuses a damaged copy before touching the live data", async () => {
		const { config, backup } = await changedAfterBackup();
		writeFileSync(
			join(backup.dir, "pulso.db"),
			"esto no es una base de datos".repeat(200),
		);
		const before = snapshot(config.dataDir);
		await expect(
			restoreBackup(config, backup.dir, { now: T0 }),
		).rejects.toThrow(/dañada/);
		expect(snapshot(config.dataDir)).toEqual(before);
		expect(
			readdirSync(config.dataDir).filter((n) => n.startsWith(".")),
		).toEqual([]);
	});

	it("refuses a folder that is not a backup", async () => {
		const { config } = await changedAfterBackup();
		await expect(
			restoreBackup(config, live(config, "files"), { now: T0 }),
		).rejects.toThrow(/no es una copia de Pulso/);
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
		).rejects.toThrow(/Los datos actuales siguen como estaban/);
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
			`INSERT INTO agent_webhooks (user_id, url, secret_enc) VALUES ('${agentId}', 'https://agent.example.com/hook', 'v1:cifrado:conotraclave')`,
		);
		rmSync(secretKeyPath(config));
		const backup = await createBackup(config, { now: T0 });
		writeFileSync(secretKeyPath(config), "clave-que-vino-despues");
		await restoreBackup(config, backup.dir, { now: T0 });
		expect(existsSync(secretKeyPath(config))).toBe(false);

		// What main.ts does on the next start.
		const full = { ...testConfig(), dataDir: config.dataDir };
		const { db, close } = await openDatabase(full);
		try {
			const keyExisted = existsSync(secretKeyPath(full));
			const ctx = buildCtx(full, db);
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

describe("startHeartbeat", () => {
	it("writes the file at once, refreshes it and removes it when stopped", async () => {
		const config = await installation();
		const beat = live(config, HEARTBEAT_FILE);
		const hb = startHeartbeat(config.dataDir, { everyMs: 20 });
		try {
			expect(existsSync(beat)).toBe(true);
			const old = new Date(Date.now() - 3600_000);
			utimesSync(beat, old, old);
			await new Promise((r) => setTimeout(r, 80));
			expect(statSync(beat).mtimeMs).toBeGreaterThan(old.getTime() + 1000);
		} finally {
			hb.stop();
		}
		expect(existsSync(beat)).toBe(false);
	});

	it("a heartbeat that cannot be written warns once and does not throw", async () => {
		const config = await installation();
		const lines: string[] = [];
		mkdirSync(live(config, HEARTBEAT_FILE)); // a directory where the file should go
		const hb = startHeartbeat(config.dataDir, {
			everyMs: 10,
			warn: (l) => lines.push(l),
		});
		await new Promise((r) => setTimeout(r, 50));
		hb.stop();
		expect(lines).toHaveLength(1);
	});
});
