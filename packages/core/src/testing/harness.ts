import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bodyTimeout,
	emptyBody,
	type LiveEventItem,
	tooLarge,
} from "@cactusdeck/pulso-shared";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { onTestFinished } from "vitest";
import type { Ctx, FileStore, Mailer, Secrets } from "../ctx";
import { pgSchema } from "../db/dialect";
import { migrate } from "../db/migrate";
import * as schema from "../db/schema";
import type { Db } from "../db/types";

export type TestCtx = Ctx & {
	/** Moves the controllable clock forward. */
	advance(ms: number): void;
	/** Closes the database and removes its temp directory (also runs automatically under Vitest). */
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
 * A fresh in-memory PostgreSQL (PGlite) with every table of `schema.pg.ts`,
 * created straight from the mirror (no migrations). Hand it to the services
 * with `createTestCtx({ db: asDb(pg), dialect: "postgres" })`. `close()`
 * stops it; under Vitest it also runs when the current test finishes.
 */
export async function openPgliteTestDb(): Promise<
	PgliteDatabase & { close(): Promise<void> }
> {
	// Loaded on demand: only PostgreSQL tests pay for the WASM build.
	const [{ PGlite }, { drizzle: drizzlePg }, kit] = await Promise.all([
		import("@electric-sql/pglite"),
		import("drizzle-orm/pglite"),
		import("drizzle-kit/api"),
	]);
	const client = new PGlite();
	const statements = await kit.generateMigration(
		await kit.generateDrizzleJson({}),
		await kit.generateDrizzleJson(pgSchema),
	);
	for (const statement of statements) await client.exec(statement);
	let closed: Promise<void> | null = null;
	const close = () => {
		closed ??= client.close();
		return closed;
	};
	try {
		onTestFinished(close);
	} catch {
		// Not inside a Vitest test: the caller must call close().
	}
	return Object.assign(drizzlePg(client), { close });
}

/**
 * A fresh, migrated file-backed libSQL database plus fast deterministic
 * collaborators. Pass `overrides` to replace any field (e.g. `{ mailer: null }`).
 * With `overrides.db` no database is opened: the caller owns (and closes) it.
 */
export async function createTestCtx(
	overrides: Partial<Ctx> = {},
): Promise<TestCtx> {
	let db: Db;
	let close = () => {};
	if (overrides.db) db = overrides.db;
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
		dialect: "sqlite",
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
