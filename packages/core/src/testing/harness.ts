import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import type { Ctx, Mailer } from "../ctx";
import { migrate } from "../db/migrate";
import * as schema from "../db/schema";
import type { Db } from "../db/types";

export type TestCtx = Ctx & {
	/** Moves the controllable clock forward. */
	advance(ms: number): void;
	/** Every message passed to the default test mailer. */
	sent: Parameters<Mailer["send"]>[0][];
};

/** Fixed instant the test clock starts at: 2026-01-01T00:00:00Z. */
export const TEST_EPOCH = Date.UTC(2026, 0, 1);

const toHex = (bytes: Uint8Array): string =>
	Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const toBase64Url = (bytes: Uint8Array): string =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

/** A fresh, empty in-memory libSQL database with foreign keys enabled. */
export async function openTestDb(): Promise<Db> {
	const client = createClient({ url: ":memory:" });
	await client.execute("PRAGMA foreign_keys = ON");
	return drizzle(client, { schema });
}

/**
 * A fresh, migrated in-memory libSQL database plus fast deterministic
 * collaborators. Pass `overrides` to replace any field (e.g. `{ mailer: null }`).
 */
export async function createTestCtx(
	overrides: Partial<Ctx> = {},
): Promise<TestCtx> {
	const db = await openTestDb();
	await migrate(db);

	let clock = TEST_EPOCH;
	const sent: TestCtx["sent"] = [];

	return {
		db,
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
		},
		policies: [],
		publicUrl: "https://pulso.test",
		version: "0.0.0-test",
		providers: { google: false, github: false },
		sent,
		...overrides,
	};
}
