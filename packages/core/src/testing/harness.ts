import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bodyTimeout,
	emptyBody,
	type LiveEventItem,
	tooLarge,
} from "@cactusdeck/pulso-shared";
import type { PGlite } from "@electric-sql/pglite";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { afterAll, beforeAll, onTestFinished } from "vitest";
import type { Ctx, FileStore, Mailer, Secrets } from "../ctx";
import { asDb, type Dialect, dialectOf, execRaw } from "../db/dialect";
import { MIGRATIONS, migrate } from "../db/migrate";
import * as schema from "../db/schema";
import type { Db } from "../db/types";
import { guardPglite } from "./pglite";

// For counters outside core (the server's tests): the statements a pooled PGlite runs.
export { pgliteProbe } from "./pglite";

export type TestCtx = Ctx & {
	/** Moves the controllable clock forward. */
	advance(ms: number): void;
	/**
	 * Closes the database and removes its temp directory (also runs
	 * automatically under Vitest). A pooled PGlite is emptied when the test
	 * finishes instead.
	 */
	close(): void;
	/** Every message passed to the default test mailer. */
	sent: Parameters<Mailer["send"]>[0][];
	/** What the default in-memory file store holds, by key. */
	storedFiles: Map<string, Uint8Array>;
	/** Every live event published through the default test bus, in order. */
	published: LiveEventItem[];
	/** The same events grouped by `publish` call (one call per committed transaction). */
	batches: LiveEventItem[][];
	/** Every warning passed to the default test logger. */
	warnings: string[];
};

/** Fixed instant the test clock starts at: 2026-01-01T00:00:00Z. */
export const TEST_EPOCH = Date.UTC(2026, 0, 1);

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Like the disk adapter: only UUID keys are storable. */
function checkKey(key: string): void {
	if (!KEY.test(key)) throw new Error("Invalid file key");
}

const toHex = (bytes: Uint8Array): string =>
	Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const toBase64Url = (bytes: Uint8Array): string =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

/**
 * A fresh, empty file-backed libSQL database in its own temp directory (like
 * production: WAL, foreign keys on). `close()` releases the client and deletes
 * the directory; under Vitest it also runs when the current test finishes.
 */
export async function openTestDb(): Promise<Db & { close(): void }> {
	const dir = mkdtempSync(join(tmpdir(), "pulso-test-"));
	const client = createClient({ url: `file:${join(dir, "test.db")}` });
	await client.execute("PRAGMA journal_mode = WAL");
	await client.execute("PRAGMA foreign_keys = ON");
	const db = drizzle(client, { schema });
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		client.close();
		rmSync(dir, { recursive: true, force: true });
	};
	try {
		onTestFinished(close);
	} catch {
		// Not inside a Vitest test: the caller must call close().
	}
	return Object.assign(db, { close });
}

/**
 * The database `createTestCtx` opens when the test does not choose one:
 * PostgreSQL (PGlite) with `PULSO_TEST_DB=pglite`, SQLite (libSQL) otherwise.
 */
export function testDialect(): Dialect {
	return process.env.PULSO_TEST_DB === "pglite" ? "postgres" : "sqlite";
}

type PgliteModules = [
	typeof import("@electric-sql/pglite"),
	typeof import("drizzle-orm/pglite"),
];
let pgliteModules: Promise<PgliteModules> | null = null;

// Loaded on demand: only PostgreSQL tests pay for the WASM build.
function loadPglite(): Promise<PgliteModules> {
	pgliteModules ??= Promise.all([
		import("@electric-sql/pglite"),
		import("drizzle-orm/pglite"),
	]);
	return pgliteModules;
}

type OpenPglite = PgliteDatabase<typeof schema> & {
	$client: PGlite;
	close(): Promise<void>;
};

/** A guarded PGlite (see `guardPglite`), empty or loaded from a data dir. */
async function startPglite(loadDataDir?: Blob | File): Promise<OpenPglite> {
	const [{ PGlite }, { drizzle: drizzlePg }] = await loadPglite();
	const raw = new PGlite(loadDataDir ? { loadDataDir } : {});
	let closed: Promise<void> | null = null;
	const close = () => {
		closed ??= raw.close();
		return closed;
	};
	// The relational API (`db.query.x.findMany`) over the tables the services use.
	return Object.assign(drizzlePg({ client: guardPglite(raw), schema }), {
		close,
	});
}

/**
 * A fresh in-memory PostgreSQL (PGlite), migrated with `MIGRATIONS.postgres`
 * (or left empty with `{ migrate: false }`). Hand it to the services with
 * `createTestCtx({ db: asDb(pg) })`. `close()` stops it; under Vitest it also
 * runs when the current test finishes.
 */
export async function openPgliteTestDb(
	options: { migrate?: boolean } = {},
): Promise<OpenPglite> {
	const db = await startPglite();
	try {
		onTestFinished(() => db.close());
	} catch {
		// Not inside a Vitest test: the caller must call close().
	}
	if (options.migrate !== false) await migrate(asDb(db));
	return db;
}

// PostgreSQL mode of createTestCtx. Starting a PGlite takes most of a second
// and ~300 MB, so each test file (one Vitest module graph) keeps its own:
// the k-th createTestCtx of a test gets instance k, and when the test
// finishes every instance it used is emptied with TRUNCATE. Instance 0 is
// migrated; the others start from a copy of a freshly migrated data dir.
type PooledPglite = { db: OpenPglite; tables: string[] };
const pool: Promise<PooledPglite>[] = [];
let migratedDataDir: Promise<Blob | File> | null = null;
let claimed = 0;

async function pooled(db: OpenPglite): Promise<PooledPglite> {
	const rows = await db.execute<{ tablename: string }>(
		sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '__pulso_migrations' ORDER BY tablename`,
	);
	return { db, tables: rows.rows.map((r) => `"${r.tablename}"`) };
}

function pooledPglite(index: number): Promise<PooledPglite> {
	const existing = pool[index];
	if (existing) return existing;
	const opening = (async () => {
		if (index === 0) {
			const db = await startPglite();
			await migrate(asDb(db));
			return pooled(db);
		}
		migratedDataDir ??= (async () => {
			const db = await startPglite();
			await migrate(asDb(db));
			const dump = await db.$client.dumpDataDir("none");
			await db.close();
			return dump;
		})();
		return pooled(await startPglite(await migratedDataDir));
	})();
	pool[index] = opening;
	return opening;
}

/** Empties the instances the finished test used, ready for the next one. */
async function resetClaimed(): Promise<void> {
	const used = pool.slice(0, claimed);
	claimed = 0;
	for (const opening of used) {
		const { db, tables } = await opening;
		// Apart: settings a test changed (forceReadOnly) would bind the TRUNCATE.
		// DISCARD ALL also drops advisory locks, temp tables and prepared statements.
		await db.$client.exec("DISCARD ALL");
		await db.$client.exec(
			`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`,
		);
		// A tag a test added (a "newer" database) would fail the next migrate.
		await db.$client.query(
			"DELETE FROM __pulso_migrations WHERE tag <> ALL($1::text[])",
			[MIGRATIONS.postgres.map((m) => m.tag)],
		);
	}
}

try {
	// Under PULSO_TEST_DB=pglite the first instance starts before the tests,
	// outside their timeouts.
	if (testDialect() === "postgres")
		beforeAll(async () => {
			await pooledPglite(0);
		}, 120_000);
	afterAll(async () => {
		const open = pool.splice(0);
		for (const opening of open) await (await opening).db.close();
	});
} catch {
	// Imported outside a Vitest file: nothing pooled to close.
}

/** The next pooled PGlite for the running test, or a fresh one outside a test. */
async function claimPglite(): Promise<{ db: Db; close: () => void }> {
	if (claimed === 0) {
		try {
			onTestFinished(resetClaimed);
		} catch {
			// Not inside a Vitest test: a fresh database the caller closes.
			const db = await startPglite();
			await migrate(asDb(db));
			return { db: asDb(db), close: () => void db.close() };
		}
	}
	const { db } = await pooledPglite(claimed++);
	// Emptied when the test finishes, not on close().
	return { db: asDb(db), close: () => {} };
}

/**
 * A fresh, migrated database plus fast deterministic collaborators: libSQL in
 * a temp file, or PostgreSQL (PGlite in memory) with `dialect: "postgres"`
 * (the default under `PULSO_TEST_DB=pglite`, see `testDialect`). Pass
 * `overrides` to replace any field (e.g. `{ mailer: null }`). With
 * `overrides.db` no database is opened: the caller owns (and closes) it, and
 * the dialect is the handle's.
 */
export async function createTestCtx(
	overrides: Partial<Ctx> = {},
): Promise<TestCtx> {
	let db: Db;
	let close = () => {};
	const dialect =
		overrides.dialect ??
		(overrides.db ? dialectOf(overrides.db) : testDialect());
	if (overrides.db) db = overrides.db;
	else if (dialect === "postgres") ({ db, close } = await claimPglite());
	else {
		const own = await openTestDb();
		await migrate(own);
		db = own;
		close = () => own.close();
	}

	let clock = TEST_EPOCH;
	const sent: TestCtx["sent"] = [];
	const warnings: string[] = [];
	const published: LiveEventItem[] = [];
	const batches: LiveEventItem[][] = [];
	const storedFiles = new Map<string, Uint8Array>();
	// When each key was last put, by the test clock (what `list` reports).
	const storedAt = new Map<string, number>();
	const files: FileStore = {
		put: async (key, data) => {
			checkKey(key);
			storedFiles.set(key, data.slice());
			storedAt.set(key, clock);
		},
		// Same rules as the server adapters: limit, deadline, empty body, and
		// nothing kept (the body cancelled) when it fails.
		putStream: async (key, body, { maxBytes, deadlineMs }) => {
			checkKey(key);
			const reader = body.getReader();
			const parts: Uint8Array[] = [];
			let size = 0;
			// The deadline cancels the body, which ends a pending read.
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				reader.cancel().catch(() => {});
			}, deadlineMs);
			try {
				for (;;) {
					let next: Awaited<ReturnType<typeof reader.read>>;
					try {
						next = await reader.read();
					} catch (e) {
						throw timedOut ? bodyTimeout() : e;
					}
					if (timedOut) throw bodyTimeout();
					if (next.done) break;
					const value = next.value ?? new Uint8Array(0);
					size += value.byteLength;
					if (size > maxBytes) throw tooLarge(maxBytes);
					parts.push(value.slice());
				}
			} catch (e) {
				reader.cancel().catch(() => {});
				throw e;
			} finally {
				clearTimeout(timer);
			}
			if (size === 0) throw emptyBody();
			const data = new Uint8Array(size);
			let at = 0;
			for (const part of parts) {
				data.set(part, at);
				at += part.byteLength;
			}
			storedFiles.set(key, data);
			storedAt.set(key, clock);
			return { size, head: data.slice(0, 16) };
		},
		get: async (key) => {
			checkKey(key);
			return storedFiles.get(key)?.slice() ?? null;
		},
		stream: async (key) => {
			checkKey(key);
			const data = storedFiles.get(key)?.slice();
			if (!data) return null;
			return {
				size: data.byteLength,
				body: new ReadableStream<Uint8Array>({
					start(controller) {
						if (data.byteLength > 0) controller.enqueue(data);
						controller.close();
					},
				}),
			};
		},
		delete: async (key) => {
			checkKey(key);
			storedFiles.delete(key);
			storedAt.delete(key);
		},
		list: async function* (prefix) {
			for (const key of [...storedFiles.keys()]) {
				if (key.startsWith(prefix))
					yield { key, modifiedAt: storedAt.get(key) ?? clock };
			}
		},
	};

	// Reversible and visibly not the plaintext; never use outside tests.
	const secrets: Secrets = {
		encrypt: async (plain) =>
			`fake:${toBase64Url(new TextEncoder().encode(plain))}`,
		decrypt: async (blob) => {
			if (!blob.startsWith("fake:")) throw new Error("Unreadable secret");
			const b64 = blob.slice(5).replace(/-/g, "+").replace(/_/g, "/");
			return new TextDecoder().decode(
				Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
			);
		},
	};

	return {
		db,
		dialect,
		now: () => clock,
		advance: (ms) => {
			clock += ms;
		},
		newId: () => crypto.randomUUID(),
		randomToken: () => toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
		sha256: async (s) =>
			toHex(
				new Uint8Array(
					await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
				),
			),
		hasher: {
			// Deliberately weak and instant; never use outside tests.
			hash: async (pw) => `test-hash:${pw}`,
			verify: async (pw, stored) => stored === `test-hash:${pw}`,
		},
		mailer: {
			send: async (msg) => {
				sent.push(msg);
			},
			ready: async () => true,
		},
		files,
		secrets,
		bus: {
			publish: (items) => {
				batches.push(items);
				published.push(...items);
			},
		},
		log: { warn: (message) => warnings.push(message) },
		policies: [],
		publicUrl: "https://pulso.test",
		version: "0.0.0-test",
		providers: { google: false, github: false },
		sent,
		storedFiles,
		warnings,
		published,
		batches,
		close,
		...overrides,
	};
}

/**
 * Makes every later write through `ctx.db` fail (or allows them again), to
 * test what a service does when the database refuses to write.
 */
export async function forceReadOnly(ctx: Ctx, on: boolean): Promise<void> {
	await execRaw(
		ctx.db,
		dialectOf(ctx.db) === "sqlite"
			? sql.raw(`PRAGMA query_only = ${on ? 1 : 0}`)
			: sql.raw(`SET default_transaction_read_only = ${on ? "on" : "off"}`),
	);
}
