import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createClient } from "@libsql/client";
import {
	bodyTimeout,
	emptyBody,
	type LiveEventItem,
	tooLarge,
} from "@ocicat/shared";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import type { drizzle as drizzlePostgresJs } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, onTestFinished } from "vitest";
import {
	type Ctx,
	FILE_KEY,
	type FileStore,
	type Mailer,
	type Secrets,
} from "../ctx";
import {
	asDb,
	type Dialect,
	dialectOf,
	execRaw,
	PG_CLIENT_TYPES,
	preparingShort,
	rowsRaw,
} from "../db/dialect";
import { MIGRATIONS, migrate } from "../db/migrate";
import * as schema from "../db/schema";
import type { Db } from "../db/types";
import { emptyHooks } from "../extensions";
import { testEngine } from "./engine";
import { guardPglite } from "./pglite";
import { watchPostgresJs } from "./postgresJs";

// For counters outside core (the server's tests): the statements a pooled
// PostgreSQL client (PGlite or postgres-js) runs.
export { statementProbe } from "./probe";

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

/** The transaction the running test code is inside (`Ctx.txScope`). */
const txStore = new AsyncLocalStorage<object>();

/** Fixed instant the test clock starts at: 2026-01-01T00:00:00Z. */
export const TEST_EPOCH = Date.UTC(2026, 0, 1);

/** Like the disk adapter: only `FILE_KEY` keys are storable. */
function checkKey(key: string): void {
	if (!FILE_KEY.test(key)) throw new Error("Invalid file key");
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
	const dir = mkdtempSync(join(tmpdir(), "ocicat-test-"));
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

export { testEngine } from "./engine";

/** The dialect of `testEngine()`: what `createTestCtx()` opens by default. */
export function testDialect(): Dialect {
	return testEngine() === "sqlite" ? "sqlite" : "postgres";
}

/**
 * What a test that asks for PostgreSQL gets: the real server under
 * `OCICAT_TEST_DB=postgres`, PGlite otherwise.
 */
const pgOnServer = (): boolean => testEngine() === "postgres";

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

// PostgreSQL mode of createTestCtx. Opening a database is slow (a PGlite takes
// most of a second and ~300 MB; on a real server it is a CREATE DATABASE and
// every migration), so each test file (one Vitest module graph) keeps its own:
// the k-th createTestCtx of a test gets instance k, and when the test finishes
// every instance it used is emptied for the next one.
type PooledPg = {
	db: Db;
	/** Clean sessions, no rows, no tables a test added, and only the migrations Ocicat knows. */
	reset(): Promise<void>;
	/** Refuses writes on every session of it (or allows them again). */
	readOnly(on: boolean): Promise<void>;
	close(): Promise<void>;
};
const pool: Promise<PooledPg>[] = [];
/** The pooled instance behind a `ctx.db`, for forceReadOnly. */
const pooledByDb = new WeakMap<object, PooledPg>();
let migratedDataDir: Promise<Blob | File> | null = null;
let claimed = 0;

const tablesOf = async (db: Db): Promise<string[]> =>
	(
		await rowsRaw<{ tablename: string }>(
			db,
			sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '__ocicat_migrations' ORDER BY tablename`,
		)
	).map((r) => `"${r.tablename}"`);

const truncate = (tables: string[]) =>
	`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`;
/**
 * Drops the tables a test created (an extension's `ext_*` and its control
 * table `__ocicat_ext_migrations`): `tables` are the ones the database had.
 */
const dropNewTables = async (
	db: Db,
	tables: string[],
	run: (statement: string) => Promise<unknown>,
) => {
	const extra = (await tablesOf(db)).filter((t) => !tables.includes(t));
	if (extra.length > 0) await run(`DROP TABLE ${extra.join(", ")} CASCADE`);
};
// A tag a test added (a "newer" database) would fail the next migrate.
const FORGET_UNKNOWN_TAGS =
	"DELETE FROM __ocicat_migrations WHERE tag <> ALL($1::text[])";
const knownTags = () => MIGRATIONS.postgres.map((m) => m.tag);

/** A migrated PGlite: from scratch, or from a copy of a freshly migrated one. */
async function pooledPglite(fromCopy: boolean): Promise<PooledPg> {
	let pg: OpenPglite;
	if (!fromCopy) {
		pg = await startPglite();
		await migrate(asDb(pg));
	} else {
		migratedDataDir ??= (async () => {
			const fresh = await startPglite();
			await migrate(asDb(fresh));
			const dump = await fresh.$client.dumpDataDir("none");
			await fresh.close();
			return dump;
		})();
		pg = await startPglite(await migratedDataDir);
	}
	const db = asDb(pg);
	const tables = await tablesOf(db);
	return {
		db,
		reset: async () => {
			// Apart: settings a test changed (forceReadOnly) would bind the TRUNCATE.
			// DISCARD ALL also drops advisory locks, temp tables and prepared statements.
			await pg.$client.exec("DISCARD ALL");
			await dropNewTables(db, tables, (q) => pg.$client.exec(q));
			await pg.$client.exec(truncate(tables));
			await pg.$client.query(FORGET_UNKNOWN_TAGS, [knownTags()]);
		},
		readOnly: async (on) => {
			await pg.$client.exec(
				`SET default_transaction_read_only = ${on ? "on" : "off"}`,
			);
		},
		close: () => pg.close(),
	};
}

/** Connections of a test database on a real server: a few, like a small pool. */
const PG_TEST_POOL = 4;

/** The superuser URL of the server `OCICAT_TEST_DB=postgres` uses. */
function testServerUrl(): string {
	const url = process.env.OCICAT_TEST_PG_URL?.trim();
	if (!url)
		throw new Error(
			"OCICAT_TEST_DB=postgres needs OCICAT_TEST_PG_URL: the URL of a superuser of a PostgreSQL for tests.",
		);
	return url;
}

function urlOf(serverUrl: string, database: string): string {
	const url = new URL(serverUrl);
	url.pathname = `/${database}`;
	return url.toString();
}

/**
 * A new database on the server of `OCICAT_TEST_PG_URL`, migrated, behind a
 * postgres-js pool built like the server's (`PG_CLIENT_TYPES`, NOTICEs
 * silent, short statements prepared) and watched for countQueries. Closing
 * it drops the database.
 */
async function pooledOnServer(): Promise<PooledPg> {
	const serverUrl = testServerUrl();
	const { drizzle: drizzleJs } = await import("drizzle-orm/postgres-js");
	const client = (url: string, max: number) =>
		drizzleJs({
			connection: { url, max, onnotice: () => {}, types: PG_CLIENT_TYPES },
		}).$client;
	const onAdmin = async (statement: string) => {
		const admin = client(serverUrl, 1);
		try {
			await admin.unsafe(statement);
		} finally {
			await admin.end();
		}
	};
	const name = `ocicat_t_${process.pid}_${crypto.randomUUID().slice(0, 8)}`;
	await onAdmin(`CREATE DATABASE "${name}"`);
	const raw = client(urlOf(serverUrl, name), PG_TEST_POOL);
	const db = asDb(
		drizzleJs({ client: watchPostgresJs(preparingShort(raw)), schema }),
	);
	const close = async () => {
		await raw.end({ timeout: 5 });
		await onAdmin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	};
	try {
		await migrate(db);
	} catch (err) {
		await close();
		throw err;
	}
	const tables = await tablesOf(db);
	// A pool has several sessions: a statement reaches all of them by taking
	// every connection at once (a test that left one busy makes this wait).
	const everySession = async (
		work: (session: ReservedSession) => Promise<unknown>,
	) => {
		const sessions = await Promise.all(
			Array.from({ length: PG_TEST_POOL }, () => raw.reserve()),
		);
		try {
			for (const session of sessions) await work(session);
		} finally {
			for (const session of sessions) session.release();
		}
	};
	return {
		db,
		reset: async () => {
			await everySession(cleanSession);
			await dropNewTables(db, tables, (q) => raw.unsafe(q));
			await raw.unsafe(truncate(tables));
			await raw.unsafe(FORGET_UNKNOWN_TAGS, [knownTags()]);
		},
		readOnly: (on) =>
			everySession((session) =>
				session.unsafe(
					`SET default_transaction_read_only = ${on ? "on" : "off"}`,
				),
			),
		close,
	};
}

/** One connection of a postgres-js pool, taken with `reserve()`. */
type ReservedSession = Awaited<
	ReturnType<ReturnType<typeof drizzlePostgresJs>["$client"]["reserve"]>
>;

/**
 * DISCARD ALL without DEALLOCATE ALL: postgres-js keeps its own statements
 * (BEGIN, COMMIT…) prepared per connection, and inside a transaction a missing
 * one aborts it, so its COMMIT silently rolls back. Only the statements a
 * test prepared with SQL go.
 */
async function cleanSession(session: ReservedSession): Promise<void> {
	await session.unsafe(
		"CLOSE ALL; RESET ALL; UNLISTEN *; SELECT pg_advisory_unlock_all(); DISCARD PLANS; DISCARD TEMP; DISCARD SEQUENCES",
	);
	const prepared = await session.unsafe<{ name: string }[]>(
		"SELECT name FROM pg_prepared_statements WHERE from_sql",
	);
	for (const { name } of prepared)
		await session.unsafe(`DEALLOCATE "${name.replaceAll('"', '""')}"`);
}

/** A new, migrated PostgreSQL of the engine the run uses. */
const openPooled = (fromCopy: boolean): Promise<PooledPg> =>
	pgOnServer() ? pooledOnServer() : pooledPglite(fromCopy);

function pooledPg(index: number): Promise<PooledPg> {
	const existing = pool[index];
	if (existing) return existing;
	const opening = openPooled(index > 0).then((pooled) => {
		pooledByDb.set(pooled.db, pooled);
		return pooled;
	});
	pool[index] = opening;
	return opening;
}

/** Empties the instances the finished test used, ready for the next one. */
async function resetClaimed(): Promise<void> {
	const used = pool.slice(0, claimed);
	claimed = 0;
	for (const opening of used) await (await opening).reset();
}

try {
	// Under OCICAT_TEST_DB=pglite or postgres the first instance opens before
	// the tests, outside their timeouts.
	if (testDialect() === "postgres")
		beforeAll(async () => {
			await pooledPg(0);
		}, 120_000);
	afterAll(async () => {
		const open = pool.splice(0);
		for (const opening of open) await (await opening).close();
	});
} catch {
	// Imported outside a Vitest file: nothing pooled to close.
}

/** The next pooled PostgreSQL for the running test, or a fresh one outside a test. */
async function claimPg(): Promise<{ db: Db; close: () => void }> {
	if (claimed === 0) {
		try {
			onTestFinished(resetClaimed);
		} catch {
			// Not inside a Vitest test: a fresh database the caller closes.
			const own = await openPooled(false);
			pooledByDb.set(own.db, own);
			return { db: own.db, close: () => void own.close() };
		}
	}
	const { db } = await pooledPg(claimed++);
	// Emptied when the test finishes, not on close().
	return { db, close: () => {} };
}

/**
 * A fresh, migrated database plus fast deterministic collaborators: libSQL in
 * a temp file, or PostgreSQL with `dialect: "postgres"` (PGlite in memory, or
 * the server of `OCICAT_TEST_PG_URL` under `OCICAT_TEST_DB=postgres`; the
 * default dialect is `testDialect()`'s). Pass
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
	else if (dialect === "postgres") ({ db, close } = await claimPg());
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
		hooks: emptyHooks(),
		// Like the server's: a nested runTx through a captured ctx is refused.
		txScope: {
			run: (tx, fn) => txStore.run(tx, fn),
			current: () => txStore.getStore(),
		},
		publicUrl: "https://ocicat.test",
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
	// A pooled PostgreSQL knows its sessions (a real server's pool has several).
	const pooled = pooledByDb.get(ctx.db);
	if (pooled) return pooled.readOnly(on);
	await execRaw(
		ctx.db,
		dialectOf(ctx.db) === "sqlite"
			? sql.raw(`PRAGMA query_only = ${on ? 1 : 0}`)
			: sql.raw(`SET default_transaction_read_only = ${on ? "on" : "off"}`),
	);
}

/**
 * Makes the database refuse, at the statement itself, every insert or update
 * of `table` (a trigger), so the driver's error names the statement and its
 * values. Returns the undo: call it in a `finally` (a pooled PostgreSQL keeps
 * triggers across tests).
 */
export async function refuseWritesTo(
	ctx: Ctx,
	table: string,
): Promise<() => Promise<void>> {
	if (!/^[a-z_]+$/.test(table)) throw new Error(`not a table name: ${table}`);
	const name = `ocicat_test_refuse_${table}`;
	if (dialectOf(ctx.db) === "sqlite") {
		for (const op of ["insert", "update"])
			await execRaw(
				ctx.db,
				sql.raw(
					`CREATE TRIGGER ${name}_${op} BEFORE ${op.toUpperCase()} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`,
				),
			);
		return async () => {
			for (const op of ["insert", "update"])
				await execRaw(ctx.db, sql.raw(`DROP TRIGGER IF EXISTS ${name}_${op}`));
		};
	}
	await execRaw(
		ctx.db,
		sql.raw(
			`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'could not extend file: No space left on device'; END $$`,
		),
	);
	await execRaw(
		ctx.db,
		sql.raw(
			`CREATE TRIGGER ${name} BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`,
		),
	);
	return async () => {
		await execRaw(
			ctx.db,
			sql.raw(`DROP TRIGGER IF EXISTS ${name} ON ${table}`),
		);
		await execRaw(ctx.db, sql.raw(`DROP FUNCTION IF EXISTS ${name}()`));
	};
}
