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

	it("backup needs only PULSO_DATA_DIR and says what the copy holds", async () => {
		const dir = await dataDir();
		const r = await run(["backup"], { PULSO_DATA_DIR: dir });
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		expect(r.out).toContain(join(dir, "backups", "20261115-100000"));
		expect(r.out).toMatch(/secret\.key/);
		expect(r.out).toMatch(/1 archivo \(adjuntos y logos\)/);
		// Logos are files, not rows: the database line does not claim them.
		expect(r.out).not.toMatch(/base de datos \([^)]*logos/);
	});

	it("with S3 the backup says the files are not in it and names the bucket to copy apart; never the credentials", async () => {
		const dir = await dataDir();
		const r = await run(["backup"], { PULSO_DATA_DIR: dir, ...S3_ENV });
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/NO incluye los archivos adjuntos ni los logos/);
		expect(r.out).not.toMatch(/base de datos \([^)]*logos/);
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
		expect(r.out).toMatch(/sin secret\.key/);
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
			"Detén Pulso antes de restaurar: docker compose stop pulso",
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
		expect(r.err).toMatch(/^PULSO_S3_ENDPOINT es obligatoria/);
		expect(r.err.split("\n")).toHaveLength(1);
	});

	it("a missing data directory is reported, not created", async () => {
		const dir = join(tempDir(), "nada");
		const r = await run(["backup"], { PULSO_DATA_DIR: dir });
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/No hay base de datos/);
		expect(existsSync(dir)).toBe(false);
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
