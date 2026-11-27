import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { memberships, runTx } from "@cactusdeck/pulso-core";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { buildCtx } from "./ctx";
import { BootError, openDatabase } from "./db";
import { tempDir, testConfig } from "./testing";

const a = { tag: "0000_a", sql: "CREATE TABLE a (id text)" };
const b = { tag: "0001_b", sql: "CREATE TABLE b (id text)" };

describe("openDatabase", () => {
	it("creates pulso.db on first run without a backup", async () => {
		const config = testConfig();
		const { db, close } = await openDatabase(config);
		try {
			expect(existsSync(join(config.dataDir, "pulso.db"))).toBe(true);
			expect(existsSync(join(config.dataDir, "backups"))).toBe(false);
			const rows = await db.all<{ tag: string }>(
				sql`SELECT tag FROM __pulso_migrations`,
			);
			expect(rows.length).toBeGreaterThan(0);
		} finally {
			await close();
		}
	});

	it("calls beforeMigrating only when there is something to migrate, before the pre-migration copy", async () => {
		const config = testConfig();
		const calls: string[] = [];
		const hook = () =>
			calls.push(
				existsSync(join(config.dataDir, "backups")) ? "after-copy" : "before",
			);
		await (
			await openDatabase(config, { migrations: [a], beforeMigrating: hook })
		).close();
		expect(calls).toEqual(["before"]);
		await (
			await openDatabase(config, { migrations: [a], beforeMigrating: hook })
		).close();
		expect(calls).toEqual(["before"]);
		await (
			await openDatabase(config, { migrations: [a, b], beforeMigrating: hook })
		).close();
		expect(calls).toEqual(["before", "before"]);
	});

	it("does not back up when nothing is pending", async () => {
		const config = testConfig();
		await (await openDatabase(config)).close();
		await (await openDatabase(config)).close();
		expect(existsSync(join(config.dataDir, "backups"))).toBe(false);
	});

	it("backs up the existing database before applying a pending migration", async () => {
		const config = testConfig();
		await (await openDatabase(config, { migrations: [a] })).close();
		const second = await openDatabase(config, { migrations: [a, b] });
		try {
			const files = readdirSync(join(config.dataDir, "backups"));
			expect(files).toHaveLength(1);
			expect(files[0]).toMatch(/^pulso-\d{8}-\d{6}-pre-0001_b\.db$/);
			// the backup holds the pre-migration state
			const backup = createClient({
				url: `file:${join(config.dataDir, "backups", files[0] ?? "")}`,
			});
			const tables = (
				await backup.execute("SELECT name FROM sqlite_master WHERE name = 'b'")
			).rows;
			backup.close();
			expect(tables).toHaveLength(0);
			const live = await second.db.all(
				sql`SELECT name FROM sqlite_master WHERE name = 'b'`,
			);
			expect(live).toHaveLength(1);
		} finally {
			await second.close();
		}
	});

	it("backup(label) copies the open SQLite database into backups/ (an extension's pre-migration copy)", async () => {
		const config = testConfig();
		const opened = await openDatabase(config, { migrations: [a] });
		try {
			await opened.db.run(sql`INSERT INTO a (id) VALUES ('x')`);
			expect(opened.backup).toBeTypeOf("function");
			await opened.backup?.("ext-sample");
			const files = readdirSync(join(config.dataDir, "backups"));
			expect(files).toHaveLength(1);
			expect(files[0]).toMatch(/^pulso-\d{8}-\d{6}-pre-ext-sample\.db$/);
			const copy = createClient({
				url: `file:${join(config.dataDir, "backups", files[0] ?? "")}`,
			});
			const rows = (await copy.execute("SELECT id FROM a")).rows;
			copy.close();
			expect(rows.map((r) => r.id)).toEqual(["x"]);
		} finally {
			await opened.close();
		}
	});

	it("keeps only the 5 newest backups", async () => {
		const config = testConfig();
		await (await openDatabase(config, { migrations: [a] })).close();
		const backups = join(config.dataDir, "backups");
		const { mkdirSync, writeFileSync } = await import("node:fs");
		mkdirSync(backups, { recursive: true });
		for (let day = 1; day <= 6; day++) {
			writeFileSync(join(backups, `pulso-2020010${day}-000000-pre-x.db`), "");
		}
		await (await openDatabase(config, { migrations: [a, b] })).close();
		const files = readdirSync(backups).sort();
		expect(files).toHaveLength(5);
		expect(files).not.toContain("pulso-20200101-000000-pre-x.db");
		expect(files.some((f) => f.endsWith("-pre-0001_b.db"))).toBe(true);
	});

	it("keeps 5 per kind: six copies before a module's migrations never delete Community's (C9)", async () => {
		const config = testConfig();
		const opened = await openDatabase(config, { migrations: [a] });
		const backups = join(config.dataDir, "backups");
		const { mkdirSync, writeFileSync } = await import("node:fs");
		mkdirSync(backups, { recursive: true });
		writeFileSync(join(backups, "pulso-20200101-000000-pre-0001_b.db"), "");
		writeFileSync(join(backups, "pulso-20200101-000001-pre-ext-other.db"), "");
		for (let day = 2; day <= 7; day++)
			writeFileSync(
				join(backups, `pulso-2020010${day}-000000-pre-ext-sample.db`),
				"",
			);
		try {
			await opened.backup?.("ext-sample");
		} finally {
			await opened.close();
		}
		const files = readdirSync(backups).sort();
		expect(files).toContain("pulso-20200101-000000-pre-0001_b.db");
		expect(files).toContain("pulso-20200101-000001-pre-ext-other.db");
		const own = files.filter((f) => f.endsWith("-pre-ext-sample.db"));
		expect(own).toHaveLength(5);
		expect(own).not.toContain("pulso-20200102-000000-pre-ext-sample.db");
		expect(own).not.toContain("pulso-20200103-000000-pre-ext-sample.db");
	});

	it("rejects a database from a newer version with a clear message", async () => {
		const config = testConfig();
		await (await openDatabase(config)).close();
		const raw = createClient({
			url: `file:${join(config.dataDir, "pulso.db")}`,
		});
		await raw.execute(
			"INSERT INTO __pulso_migrations (tag, applied_at) VALUES ('9999_future', 1)",
		);
		raw.close();
		const err = await openDatabase(config).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(PulsoError);
		expect((err as PulsoError).message).toContain("más nueva");
		expect(existsSync(join(config.dataDir, "backups"))).toBe(false);
	});

	it("enforces foreign keys and busy_timeout on the connections transactions use", async () => {
		const config = testConfig();
		const { db, close } = await openDatabase(config);
		try {
			const ctx = buildCtx(config, { db, dialect: "sqlite" });
			const seen = await runTx(ctx, async (tx) => ({
				fk: await tx.all<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`),
				bt: await tx.all<{ timeout: number }>(sql`PRAGMA busy_timeout`),
				// a read on another connection while this transaction is open
				readerBt: await db.all<{ timeout: number }>(sql`PRAGMA busy_timeout`),
				readerFk: await db.all<{ foreign_keys: number }>(
					sql`PRAGMA foreign_keys`,
				),
			}));
			expect(seen.fk[0]?.foreign_keys).toBe(1);
			expect(seen.bt[0]?.timeout).toBe(5000);
			expect(seen.readerBt[0]?.timeout).toBe(5000);
			expect(seen.readerFk[0]?.foreign_keys).toBe(1);

			await expect(
				runTx(ctx, (tx) =>
					tx.insert(memberships).values({
						workspaceId: "nope",
						userId: "nope",
						role: "member",
						createdAt: 0,
					}),
				),
			).rejects.toThrow();
			const mode = await db.all<{ journal_mode: string }>(
				sql`PRAGMA journal_mode`,
			);
			expect(mode[0]?.journal_mode).toBe("wal");
		} finally {
			await close();
		}
	});

	it("reports an unwritable data directory as one Spanish line, not a stack", async () => {
		const file = join(tempDir(), "a-file");
		writeFileSync(file, "x");
		const config = testConfig({ dataDir: join(file, "data") });
		const err = await openDatabase(config).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(BootError);
		const message = (err as Error).message;
		expect(message).toContain("PULSO_DATA_DIR");
		expect(message).toContain(config.dataDir);
		expect(message).not.toContain("\n");
	});

	// Root ignores directory permissions, so the refusal cannot be staged as root.
	it.skipIf(process.getuid?.() === 0)(
		"C8: an existing data directory it cannot write to is refused before opening, with the chown hint in Docker",
		async () => {
			const dataDir = join(tempDir(), "data");
			mkdirSync(dataDir);
			chmodSync(dataDir, 0o555);
			try {
				const plain = await openDatabase(testConfig({ dataDir })).catch(
					(e: unknown) => e,
				);
				expect(plain).toBeInstanceOf(BootError);
				const message = (plain as Error).message;
				expect(message).toMatch(
					new RegExp(
						`^No se puede escribir en PULSO_DATA_DIR \\(${dataDir}\\)`,
					),
				);
				expect(message).not.toContain("chown");
				expect(message).not.toContain("\n");
				const docker = await openDatabase(
					testConfig({ dataDir, inDocker: true }),
				).catch((e: unknown) => e);
				expect(docker).toBeInstanceOf(BootError);
				expect((docker as Error).message).toContain(
					"En Docker: sudo chown -R 10001:10001 <carpeta del volumen>",
				);
				expect(readdirSync(dataDir)).toEqual([]);
			} finally {
				chmodSync(dataDir, 0o755);
			}
		},
	);

	it("the writability probe leaves nothing behind", async () => {
		const config = testConfig();
		await (await openDatabase(config)).close();
		expect(
			readdirSync(config.dataDir).filter((f) => !f.startsWith("pulso.db")),
		).toEqual([]);
	});

	it("reports a database file that cannot be opened as one Spanish line", async () => {
		const config = testConfig();
		// a directory where the database file should be
		mkdirSync(join(config.dataDir, "pulso.db"), { recursive: true });
		const err = await openDatabase(config).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(BootError);
		expect((err as Error).message).toContain("pulso.db");
		expect((err as Error).message).not.toContain("\n");
	});

	it("does not migrate when the backup cannot be created", async () => {
		const config = testConfig();
		await (await openDatabase(config, { migrations: [a] })).close();
		const file = join(config.dataDir, "pulso.db");
		// a regular file where the backups directory should be
		writeFileSync(join(config.dataDir, "backups"), "not a directory");
		const before = readFileSync(file);

		const err = await openDatabase(config, { migrations: [a, b] }).catch(
			(e: unknown) => e,
		);
		expect(err).toBeInstanceOf(Error);
		const message = (err as Error).message;
		expect(message).toContain("No se pudo crear la copia de seguridad");
		expect(message).toContain(join(config.dataDir, "backups"));
		expect(message).toContain("No se actualizó la base de datos.");
		expect(message).not.toContain("\n");

		const raw = createClient({ url: `file:${file}` });
		const applied = (await raw.execute("SELECT tag FROM __pulso_migrations"))
			.rows;
		const tables = (
			await raw.execute("SELECT name FROM sqlite_master WHERE name = 'b'")
		).rows;
		raw.close();
		expect(applied.map((r) => r.tag)).toEqual(["0000_a"]);
		expect(tables).toHaveLength(0);
		expect(readFileSync(file).equals(before)).toBe(true);
	});

	it("includes data that is committed but still only in the WAL", async () => {
		const config = testConfig();
		await (await openDatabase(config, { migrations: [a] })).close();
		const file = join(config.dataDir, "pulso.db");
		// keep this connection open so the WAL is not folded into the main file
		const writer = createClient({ url: `file:${file}` });
		try {
			await writer.execute("INSERT INTO a (id) VALUES ('only-in-wal')");
			const { close } = await openDatabase(config, { migrations: [a, b] });
			await close();
			const [name] = readdirSync(join(config.dataDir, "backups"));
			const backup = createClient({
				url: `file:${join(config.dataDir, "backups", name ?? "")}`,
			});
			const rows = (await backup.execute("SELECT id FROM a")).rows;
			backup.close();
			expect(rows.map((r) => r.id)).toEqual(["only-in-wal"]);
		} finally {
			writer.close();
		}
	});

	it("leaves no partial files and only completed backups in backups/", async () => {
		const config = testConfig();
		await (await openDatabase(config, { migrations: [a] })).close();
		await (await openDatabase(config, { migrations: [a, b] })).close();
		const files = readdirSync(join(config.dataDir, "backups"));
		expect(files.every((f) => /^pulso-.*\.db$/.test(f))).toBe(true);
	});
});
