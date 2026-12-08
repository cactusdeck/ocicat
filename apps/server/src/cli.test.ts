import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HEARTBEAT_FILE } from "./backup";
import { runCli } from "./cli";
import { openDatabase } from "./db";
import { tempDir, testConfig } from "./testing";

const root = new URL("..", import.meta.url).pathname;
const T0 = Date.UTC(2026, 10, 15, 10, 0, 0);
let scratch: string | undefined;
afterEach(() => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

async function run(argv: string[], env: NodeJS.ProcessEnv, now = T0) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runCli(argv, env, {
		out: (l) => out.push(l),
		err: (l) => err.push(l),
		now: () => now,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

async function dataDir(): Promise<string> {
	const config = testConfig();
	await (await openDatabase(config)).close();
	writeFileSync(join(config.dataDir, "secret.key"), "k", { mode: 0o600 });
	mkdirSync(join(config.dataDir, "files", "ab"), { recursive: true });
	writeFileSync(
		join(config.dataDir, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
		"uno",
	);
	return config.dataDir;
}

const S3_ENV = {
	PULSO_S3_ENDPOINT: "https://s3.example.com",
	PULSO_S3_BUCKET: "pulso-archivos",
	PULSO_S3_ACCESS_KEY_ID: "AKIAEXAMPLE",
	PULSO_S3_SECRET_ACCESS_KEY: "muy-secreto-no-mostrar",
};

describe("pulso CLI", () => {
	it("help (and no arguments) explain both commands and exit 0; an unknown command exits 2", async () => {
		for (const argv of [["--help"], ["help"], []]) {
			const r = await run(argv, {});
			expect(r.code).toBe(argv.length === 0 ? 2 : 0);
			expect(r.out + r.err).toMatch(/pulso backup/);
			expect(r.out + r.err).toMatch(/pulso restore/);
		}
		const bad = await run(["copiar"], {});
		expect(bad.code).toBe(2);
		expect(bad.err).toMatch(/copiar/);
	});

	it("help is in English: the usage line first and no Spanish word", async () => {
		const r = await run(["help"], {});
		expect(r.out.startsWith("Usage: pulso <command>")).toBe(true);
		const spanish = new Set(
			readFileSync(join(root, "../../scripts/spanish-words.txt"), "utf8")
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line !== "" && !line.startsWith("#")),
		);
		// Command flags (`--no-deps`) are not words.
		const words =
			r.out
				.replace(/--[a-z-]+/g, " ")
				.toLowerCase()
				.match(/\p{L}+/gu) ?? [];
		expect(words.filter((word) => spanish.has(word))).toEqual([]);
	});

	it("backup needs only PULSO_DATA_DIR and says what the copy holds", async () => {
		const dir = await dataDir();
		const r = await run(["backup"], { PULSO_DATA_DIR: dir });
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		expect(r.out).toContain(join(dir, "backups", "20261115-100000"));
		expect(r.out).toMatch(/secret\.key/);
		expect(r.out).toMatch(/1 file \(attachments and logos\)/);
		// Logos are files, not rows: the database line does not claim them.
		expect(r.out).not.toMatch(/database \([^)]*logos/);
	});

	it("with S3 the backup says the files are not in it and names the bucket to copy apart; never the credentials", async () => {
		const dir = await dataDir();
		const r = await run(["backup"], { PULSO_DATA_DIR: dir, ...S3_ENV });
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/NOT include the attachments or the logos/);
		expect(r.out).not.toMatch(/database \([^)]*logos/);
		expect(r.out).toContain("pulso-archivos");
		expect(r.out).toContain("pulso/");
		expect(r.out + r.err).not.toContain("muy-secreto-no-mostrar");
		expect(r.out + r.err).not.toContain("AKIAEXAMPLE");
		expect(
			readdirSync(join(dir, "backups", "20261115-100000")).includes("files"),
		).toBe(false);
	});

	it("a backup without secret.key warns about it", async () => {
		const dir = await dataDir();
		rmSync(join(dir, "secret.key"));
		const r = await run(["backup"], { PULSO_DATA_DIR: dir });
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/no secret\.key/);
	});

	it("restore refuses while Pulso runs, then restores and says where the old data went", async () => {
		const dir = await dataDir();
		await run(["backup"], { PULSO_DATA_DIR: dir });
		const backupDir = join(dir, "backups", "20261115-100000");
		writeFileSync(join(dir, HEARTBEAT_FILE), "");
		const now = Date.now();
		const refused = await run(
			["restore", backupDir],
			{ PULSO_DATA_DIR: dir },
			now,
		);
		expect(refused.code).toBe(1);
		expect(refused.err).toBe(
			"Stop Pulso before restoring: docker compose stop pulso",
		);
		const ok = await run(
			["restore", backupDir],
			{ PULSO_DATA_DIR: dir },
			now + 31_000,
		);
		expect(ok.err).toBe("");
		expect(ok.code).toBe(0);
		expect(ok.out).toMatch(/before-restore-/);
	});

	it("round trip with a space and an apostrophe in the data path and a trailing slash on the backup path", async () => {
		const config = testConfig({
			dataDir: join(tempDir(), "mis datos", "pulso's data"),
		});
		await (await openDatabase(config)).close();
		const dir = config.dataDir;
		writeFileSync(join(dir, "secret.key"), "k", { mode: 0o600 });
		mkdirSync(join(dir, "files", "ab"), { recursive: true });
		const file = join(
			dir,
			"files",
			"ab",
			"ab000000-0000-4000-8000-000000000001",
		);
		writeFileSync(file, "uno");
		const env = { PULSO_DATA_DIR: dir };
		const made = await run(["backup"], env);
		expect(made.err).toBe("");
		expect(made.code).toBe(0);
		writeFileSync(file, "cambiado");
		const back = await run(
			["restore", `${join(dir, "backups", "20261115-100000")}/`],
			env,
			T0 + 60_000,
		);
		expect(back.err).toBe("");
		expect(back.code).toBe(0);
		expect(readFileSync(file, "utf8")).toBe("uno");
		expect(readdirSync(dir)).toContain("before-restore-20261115-100100");
	});

	it("restore without a folder is a usage error", async () => {
		const r = await run(["restore"], { PULSO_DATA_DIR: tempDir() });
		expect(r.code).toBe(2);
		expect(r.err).toMatch(/pulso restore/);
	});

	it("a broken PULSO_S3_* is a one-line error, and PULSO_PUBLIC_URL is never needed", async () => {
		const dir = await dataDir();
		const r = await run(["backup"], {
			PULSO_DATA_DIR: dir,
			PULSO_S3_BUCKET: "solo-el-bucket",
		});
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/^PULSO_S3_ENDPOINT is required/);
		expect(r.err.split("\n")).toHaveLength(1);
	});

	it("a missing data directory is reported, not created", async () => {
		const dir = join(tempDir(), "nada");
		const r = await run(["backup"], { PULSO_DATA_DIR: dir });
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/There is no database/);
		expect(existsSync(dir)).toBe(false);
	});
});

const PG_PASSWORD = "s3cr3t-Cl4ve";
const PG_URL = `postgres://pulso:${PG_PASSWORD}@db.internal:6543/tablero?sslmode=require`;

/** A data directory of a PostgreSQL installation: secret.key and files/, no pulso.db. */
function pgDataDir(): string {
	const dir = tempDir();
	writeFileSync(join(dir, "secret.key"), "clave-original", { mode: 0o600 });
	mkdirSync(join(dir, "files", "ab"), { recursive: true });
	writeFileSync(
		join(dir, "files", "ab", "ab000000-0000-4000-8000-000000000001"),
		"uno",
	);
	return dir;
}

const clean = (text: string) => {
	expect(text).not.toContain(PG_PASSWORD);
	expect(text).not.toContain(PG_URL);
};

describe("pulso CLI with PostgreSQL", () => {
	it("backup without --files-only exits 2, suggests pg_dump without the password and creates nothing", async () => {
		const dir = pgDataDir();
		const r = await run(["backup"], {
			PULSO_DATA_DIR: dir,
			PULSO_DATABASE_URL: PG_URL,
		});
		expect(r.code).toBe(2);
		clean(r.out + r.err);
		expect(r.err).toContain("pg_dump -Fc -h db.internal -p 6543 -U pulso");
		// The dump holds password hashes and encrypted secrets: 0600, like pulso backup.
		expect(r.err).toMatch(/\(umask 077; (PGSSLMODE=\S+ )?pg_dump -Fc [^\n]*\)/);
		expect(r.err).toContain("tablero");
		expect(r.err).toMatch(/provider/);
		expect(r.err).toContain("pulso backup --files-only");
		expect(existsSync(join(dir, "backups"))).toBe(false);
	});

	it("restore without --files-only exits 2, suggests pg_restore without the password and touches nothing", async () => {
		const dir = pgDataDir();
		const r = await run(["restore", join(dir, "backups", "20261115-100000")], {
			PULSO_DATA_DIR: dir,
			PULSO_DATABASE_URL: PG_URL,
		});
		expect(r.code).toBe(2);
		clean(r.out + r.err);
		expect(r.err).toContain("pg_restore");
		expect(r.err).toContain("-h db.internal -p 6543 -U pulso");
		expect(r.err).toContain("pulso restore --files-only");
		expect(readdirSync(dir).sort()).toEqual(["files", "secret.key"]);
	});

	it("the default port and a user-only URL give the shortest command", async () => {
		const r = await run(["backup"], {
			PULSO_DATA_DIR: pgDataDir(),
			PULSO_DATABASE_URL: "postgres://pulso:x@db/pulso",
		});
		expect(r.code).toBe(2);
		expect(r.err).toContain("pg_dump -Fc -h db -U pulso");
		expect(r.err).not.toContain("-p 5432");
		// "db" is the PostgreSQL service of deploy/docker-compose.postgres.yml.
		expect(r.err).toContain(
			"(umask 077; docker compose exec -T db pg_dump -Fc -U pulso pulso > pulso-20261115-100000.dump)",
		);
	});

	it("backup --files-only copies secret.key and files/ with a manifest, and no database", async () => {
		const dir = pgDataDir();
		const env = { PULSO_DATA_DIR: dir, PULSO_DATABASE_URL: PG_URL };
		const r = await run(["backup", "--files-only"], env);
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		clean(r.out);
		const copy = join(dir, "backups", "20261115-100000");
		expect(r.out).toContain(copy);
		expect(r.out).toMatch(/secret\.key/);
		expect(r.out).toMatch(/1 file \(attachments and logos\)/);
		expect(r.out).toMatch(/NOT include the database/);
		expect(r.out).toMatch(/\(umask 077; (PGSSLMODE=\S+ )?pg_dump -Fc /);
		expect(readdirSync(copy).sort()).toEqual([
			"files",
			"manifest.json",
			"secret.key",
		]);
		const manifest = JSON.parse(
			readFileSync(join(copy, "manifest.json"), "utf8"),
		);
		expect(manifest).toEqual({
			version: expect.any(String),
			schema: null,
			createdAt: new Date(T0).toISOString(),
			s3: false,
			secretKey: true,
			attachments: { count: 1, bytes: 3 },
			module: false,
			filesOnly: true,
			database: "postgres",
		});
	});

	it("restore --files-only brings secret.key and files/ back and keeps what was there aside", async () => {
		const dir = pgDataDir();
		const env = { PULSO_DATA_DIR: dir, PULSO_DATABASE_URL: PG_URL };
		expect((await run(["backup", "--files-only"], env)).code).toBe(0);
		const file = join(
			dir,
			"files",
			"ab",
			"ab000000-0000-4000-8000-000000000001",
		);
		writeFileSync(file, "cambiado");
		writeFileSync(join(dir, "secret.key"), "otra-clave");
		const back = await run(
			["restore", "--files-only", join(dir, "backups", "20261115-100000")],
			env,
			T0 + 60_000,
		);
		expect(back.err).toBe("");
		expect(back.code).toBe(0);
		clean(back.out);
		expect(back.out).toMatch(/before-restore-20261115-100100/);
		expect(back.out).toMatch(/database/);
		expect(readFileSync(file, "utf8")).toBe("uno");
		expect(readFileSync(join(dir, "secret.key"), "utf8")).toBe(
			"clave-original",
		);
		const aside = join(dir, "before-restore-20261115-100100");
		expect(readdirSync(aside).sort()).toEqual(["files", "secret.key"]);
		expect(readFileSync(join(aside, "secret.key"), "utf8")).toBe("otra-clave");
	});

	it("a bad PULSO_DATABASE_URL is a one-line error that never repeats it", async () => {
		const url = `mysql://pulso:${PG_PASSWORD}@db/pulso`;
		const r = await run(["backup", "--files-only"], {
			PULSO_DATA_DIR: pgDataDir(),
			PULSO_DATABASE_URL: url,
		});
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/^PULSO_DATABASE_URL/);
		expect(r.err.split("\n")).toHaveLength(1);
		expect(r.err).not.toContain(PG_PASSWORD);
	});
});

describe("pulso CLI --files-only", () => {
	it("help explains --files-only", async () => {
		const r = await run(["help"], {});
		expect(r.out).toMatch(/pulso backup --files-only/);
		expect(r.out).toMatch(/pulso restore --files-only <folder>/);
		expect(r.out).toMatch(/PULSO_DATABASE_URL/);
	});

	it("works with SQLite too: the copy has no pulso.db and says so", async () => {
		const dir = await dataDir();
		const r = await run(["backup", "--files-only"], { PULSO_DATA_DIR: dir });
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/NOT include the database/);
		const copy = join(dir, "backups", "20261115-100000");
		expect(readdirSync(copy)).not.toContain("pulso.db");
		expect(
			JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8")),
		).toMatchObject({ filesOnly: true, database: "sqlite", schema: null });
	});

	it("a files-only copy is not restored as a full one, nor a full one as files-only", async () => {
		const dir = await dataDir();
		const env = { PULSO_DATA_DIR: dir };
		await run(["backup", "--files-only"], env);
		await run(["backup"], env, T0 + 60_000);
		const filesOnly = join(dir, "backups", "20261115-100000");
		const full = join(dir, "backups", "20261115-100100");
		const a = await run(["restore", filesOnly], env, T0 + 120_000);
		expect(a.code).toBe(1);
		expect(a.err).toMatch(/pulso restore --files-only/);
		const b = await run(["restore", "--files-only", full], env, T0 + 120_000);
		expect(b.code).toBe(1);
		expect(b.err).toMatch(/full backup/);
		expect(readdirSync(dir).filter((n) => n.startsWith("before-"))).toEqual([]);
	});

	it("wrong arguments are usage errors (exit 2)", async () => {
		const dir = await dataDir();
		for (const argv of [
			["backup", "--otra"],
			["backup", "--files-only", "extra"],
			["restore", "--files-only"],
			["restore", "--files-only", "a", "b"],
			["restore", "--otra", "a"],
		]) {
			const r = await run(argv, { PULSO_DATA_DIR: dir });
			expect(r.code, argv.join(" ")).toBe(2);
		}
	});
});

it("the built dist/cli.js starts with a shebang and answers --help", () => {
	scratch = mkdtempSync(join(root, ".tmp-cli-"));
	const outfile = join(scratch, "dist", "main.js");
	mkdirSync(join(scratch, "dist"), { recursive: true });
	execFileSync("node", ["scripts/build.mjs", outfile], {
		cwd: root,
		stdio: "pipe",
	});
	const cli = join(scratch, "dist", "cli.js");
	expect(readFileSync(cli, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(
		true,
	);
	const r = spawnSync(process.execPath, [cli, "--help"], {
		cwd: scratch,
		env: { PATH: process.env.PATH },
		encoding: "utf8",
	});
	expect(r.status).toBe(0);
	expect(r.stdout).toMatch(/pulso restore/);
});
