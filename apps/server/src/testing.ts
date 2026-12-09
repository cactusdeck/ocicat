import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import postgres from "postgres";
import { afterEach } from "vitest";
import type { Config } from "./config";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/**
 * A real PostgreSQL for the tests that need one (lock, credentials, int8 as
 * strings): a superuser URL in `OCICAT_TEST_PG_URL`. Without it those tests
 * are skipped (their `describe` says so).
 */
export const PG_TEST_URL = process.env.OCICAT_TEST_PG_URL?.trim() || null;

const pgDatabases: string[] = [];
afterEach(async () => {
	const names = pgDatabases.splice(0);
	if (names.length === 0 || !PG_TEST_URL) return;
	const admin = postgres(PG_TEST_URL, { max: 1, onnotice: () => {} });
	try {
		for (const name of names)
			await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	} finally {
		await admin.end();
	}
});

/**
 * The URL of a new, empty database on `OCICAT_TEST_PG_URL`'s server, dropped
 * after the current test.
 */
export async function tempPgDatabase(): Promise<string> {
	if (!PG_TEST_URL) throw new Error("OCICAT_TEST_PG_URL is not set");
	const name = `ocicat_t_${randomBytes(6).toString("hex")}`;
	const admin = postgres(PG_TEST_URL, { max: 1, onnotice: () => {} });
	try {
		await admin.unsafe(`CREATE DATABASE "${name}"`);
	} finally {
		await admin.end();
	}
	pgDatabases.push(name);
	const url = new URL(PG_TEST_URL);
	url.pathname = `/${name}`;
	return url.toString();
}

/** A temp directory removed after the current test. */
export function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "ocicat-server-test-"));
	dirs.push(dir);
	return dir;
}

/** Every regular file under `dir`, relative to it, sorted (empty when `dir` does not exist). */
export function filesUnder(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(dir, join(e.parentPath, e.name)))
		.sort();
}

/**
 * A valid `Config` in a fresh temp data directory: SQLite in
 * `<dataDir>/ocicat.db` (also when `overrides` moves `dataDir`) unless
 * `overrides.database` says otherwise.
 */
/** The test apps' public URL unless a test sets another: https, as an installation. */
export const TEST_PUBLIC_URL = "https://ocicat.test";

export function testConfig(overrides: Partial<Config> = {}): Config {
	const dataDir = overrides.dataDir ?? join(tempDir(), "data");
	return {
		publicUrl: TEST_PUBLIC_URL,
		port: 3000,
		dataDir,
		database: { dialect: "sqlite", path: join(dataDir, "ocicat.db") },
		smtp: null,
		google: null,
		github: null,
		webDir: null,
		trustProxy: false,
		s3: null,
		inDocker: false,
		timeZone: "UTC",
		minFreeBytes: 512 * 1024 * 1024,
		mailDelayMs: 120_000,
		mailEveryMs: 30_000,
		adoptDatabase: null,
		extensionDisabled: false,
		...overrides,
	};
}
