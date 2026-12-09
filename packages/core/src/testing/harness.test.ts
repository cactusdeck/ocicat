import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx";
import { asDb, dialectOf, execRaw, rowsRaw } from "../db/dialect";
import { migrateExtension, pendingMigrations } from "../db/migrate";
import { instanceSettings, users } from "../db/schema";
import { runTx } from "../db/tx";
import {
	createTestCtx,
	forceReadOnly,
	openPgliteTestDb,
	TEST_EPOCH,
	testDialect,
	testEngine,
} from "./harness";
import { countQueries } from "./queryCount";

describe("createTestCtx", () => {
	it("has a controllable clock", async () => {
		const ctx = await createTestCtx();
		expect(ctx.now()).toBe(TEST_EPOCH);
		ctx.advance(1500);
		expect(ctx.now()).toBe(TEST_EPOCH + 1500);
	});

	it("gives each call its own database", async () => {
		const a = await createTestCtx();
		const b = await createTestCtx();
		await a.db.insert(instanceSettings).values({ key: "name", value: "A" });
		expect(await b.db.query.instanceSettings.findMany()).toEqual([]);
		expect(await a.db.query.instanceSettings.findMany()).toHaveLength(1);
	});

	it("produces ids, url-safe tokens and hex hashes", async () => {
		const ctx = await createTestCtx();
		expect(ctx.newId()).not.toBe(ctx.newId());
		expect(ctx.randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(await ctx.sha256("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("has a secrets port whose blobs hide the plaintext and round-trip", async () => {
		const ctx = await createTestCtx();
		const blob = await ctx.secrets.encrypt("whsec_naïve");
		expect(blob).not.toContain("whsec_");
		expect(await ctx.secrets.decrypt(blob)).toBe("whsec_naïve");
		expect(await ctx.secrets.decrypt(await ctx.secrets.encrypt(""))).toBe("");
		await expect(ctx.secrets.decrypt("not-a-blob")).rejects.toThrow();
	});

	it("hashes and verifies passwords with the fast test hasher", async () => {
		const ctx = await createTestCtx();
		const stored = await ctx.hasher.hash("secret");
		expect(await ctx.hasher.verify("secret", stored)).toBe(true);
		expect(await ctx.hasher.verify("other", stored)).toBe(false);
	});

	it("collects sent mail, or has none when mailer is null", async () => {
		const ctx = await createTestCtx();
		const msg = { to: "a@b.c", subject: "s", text: "t", html: "<p>t</p>" };
		await ctx.mailer?.send(msg);
		expect(ctx.sent).toEqual([msg]);
		expect(await ctx.mailer?.ready()).toBe(true);
		expect((await createTestCtx({ mailer: null })).mailer).toBeNull();
	});
});

// CI's postgres job: every suite through postgres-js against the server of OCICAT_TEST_PG_URL.
describe.skipIf(process.env.OCICAT_TEST_DB !== "postgres")(
	"createTestCtx under OCICAT_TEST_DB=postgres",
	{ timeout: 30_000 },
	() => {
		it("opens a database of OCICAT_TEST_PG_URL's server through postgres-js, read and written like the server's pool", async () => {
			const ctx = await createTestCtx();
			expect(ctx.dialect).toBe("postgres");
			const client = (ctx.db as unknown as { $client: { reserve?: unknown } })
				.$client;
			// A postgres-js pool (PGlite has no reserve()).
			expect(typeof client.reserve).toBe("function");
			const [where] = await rowsRaw<{ db: string }>(
				ctx.db,
				sql`SELECT current_database() AS db`,
			);
			expect(where?.db).toMatch(/^ocicat_t_/);
			await ctx.db.insert(users).values({
				id: "u1",
				kind: "person",
				name: "Ada",
				locale: "es",
				theme: "system",
				isInstanceAdmin: true,
				createdAt: 1_767_225_600_123,
			});
			const [ada] = await ctx.db.select().from(users);
			expect(ada?.isInstanceAdmin).toBe(true);
			expect(ada?.createdAt).toBe(1_767_225_600_123);
		});

		it("a read through ctx.db while a transaction is open answers with what was committed", async () => {
			const ctx = await createTestCtx();
			let release: () => void = () => {};
			const gate = new Promise<void>((r) => {
				release = r;
			});
			let inside = -1;
			const open = runTx(ctx, async (tx) => {
				await tx.insert(instanceSettings).values({ key: "k", value: "v" });
				inside = (await ctx.db.select().from(instanceSettings)).length;
				await gate;
			});
			await new Promise((r) => setTimeout(r, 50));
			release();
			await open;
			expect(inside).toBe(0);
			expect(await ctx.db.select().from(instanceSettings)).toHaveLength(1);
		});
	},
);

// Starting a PGlite takes seconds on a loaded machine.
describe("createTestCtx on either database", { timeout: 30_000 }, () => {
	it("opens the dialect asked for, OCICAT_TEST_DB's by default, or the given handle's", async () => {
		const sqlite = await createTestCtx({ dialect: "sqlite" });
		const postgres = await createTestCtx({ dialect: "postgres" });
		expect([sqlite.dialect, dialectOf(sqlite.db)]).toEqual([
			"sqlite",
			"sqlite",
		]);
		expect([postgres.dialect, dialectOf(postgres.db)]).toEqual([
			"postgres",
			"postgres",
		]);
		expect((await createTestCtx()).dialect).toBe(testDialect());
		const own = await openPgliteTestDb();
		expect((await createTestCtx({ db: asDb(own) })).dialect).toBe("postgres");
	});

	it("gives each PostgreSQL call of a test its own migrated database", async () => {
		const a = await createTestCtx({ dialect: "postgres" });
		const b = await createTestCtx({ dialect: "postgres" });
		const c = await createTestCtx({ dialect: "postgres" });
		await a.db.insert(instanceSettings).values({ key: "name", value: "A" });
		await c.db.insert(instanceSettings).values({ key: "name", value: "C" });
		expect(await a.db.select().from(instanceSettings)).toHaveLength(1);
		expect(await b.db.select().from(instanceSettings)).toEqual([]);
		expect(await c.db.select().from(instanceSettings)).toEqual([
			{ key: "name", value: "C" },
		]);
	});

	// These two run in order: the second sees what the first left behind.
	it("a PostgreSQL database written in one test…", async () => {
		const a = await createTestCtx({ dialect: "postgres" });
		const b = await createTestCtx({ dialect: "postgres" });
		for (const ctx of [a, b])
			await ctx.db.insert(instanceSettings).values({ key: "k", value: "v" });
		await forceReadOnly(a, true);
	});

	it("…is empty and writable again in the next one", async () => {
		const a = await createTestCtx({ dialect: "postgres" });
		const b = await createTestCtx({ dialect: "postgres" });
		for (const ctx of [a, b]) {
			expect(await ctx.db.select().from(instanceSettings)).toEqual([]);
			await ctx.db.insert(instanceSettings).values({ key: "k", value: "v" });
		}
	});

	// These two run in order too: session state and unknown migration tags.
	it("a PostgreSQL session left with a lock, a temp table, a prepared statement and a future migration…", async () => {
		for (const ctx of [
			await createTestCtx({ dialect: "postgres" }),
			await createTestCtx({ dialect: "postgres" }),
		]) {
			await execRaw(
				ctx.db,
				sql`INSERT INTO __ocicat_migrations (tag, applied_at) VALUES ('9999_future', 1)`,
			);
			await execRaw(ctx.db, sql`SELECT pg_advisory_lock(42)`);
			await execRaw(ctx.db, sql`CREATE TEMP TABLE leftover (id text)`);
			await execRaw(ctx.db, sql`PREPARE leftover_q AS SELECT 1`);
		}
	});

	it("…starts the next test clean", async () => {
		for (const ctx of [
			await createTestCtx({ dialect: "postgres" }),
			await createTestCtx({ dialect: "postgres" }),
		]) {
			expect(await pendingMigrations(ctx.db)).toEqual([]);
			const [state] = await rowsRaw<{
				locks: number;
				temp: string | null;
				prepared: number;
			}>(
				ctx.db,
				sql`SELECT (SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory') AS locks, to_regclass('pg_temp.leftover')::text AS temp, (SELECT count(*)::int FROM pg_prepared_statements WHERE from_sql) AS prepared`,
			);
			expect(state).toEqual({ locks: 0, temp: null, prepared: 0 });
		}
	});

	// In order as well: what an extension's migrations create.
	it("a PostgreSQL database where an extension created its tables and control rows…", async () => {
		for (const ctx of [
			await createTestCtx({ dialect: "postgres" }),
			await createTestCtx({ dialect: "postgres" }),
		]) {
			await migrateExtension(ctx, "demo", [
				{ tag: "0000_a", sql: "CREATE TABLE ext_demo_a (id text)" },
			]);
			await execRaw(ctx.db, sql`INSERT INTO ext_demo_a (id) VALUES ('x')`);
		}
	});

	it("…has neither in the next test", async () => {
		for (const ctx of [
			await createTestCtx({ dialect: "postgres" }),
			await createTestCtx({ dialect: "postgres" }),
		]) {
			expect(
				await rowsRaw(
					ctx.db,
					sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('ext_demo_a', '__ocicat_ext_migrations')`,
				),
			).toEqual([]);
			expect(
				await migrateExtension(ctx, "demo", [
					{ tag: "0000_a", sql: "CREATE TABLE ext_demo_a (id text)" },
				]),
			).toEqual({ applied: ["0000_a"] });
		}
	});

	// PGlite's guard; a real server answers that read (see the OCICAT_TEST_DB=postgres block).
	it.skipIf(testEngine() === "postgres")(
		"fails at once on a read through ctx.db inside runTx on PGlite; outside, a read waits",
		async () => {
			const ctx = await createTestCtx({ dialect: "postgres" });
			const err = await runTx(ctx, async () =>
				ctx.db.select().from(users),
			).then(
				() => null,
				(e: Error) => e,
			);
			expect(String(err?.cause)).toMatch(/pass tx/);
			let release: () => void = () => {};
			const gate = new Promise<void>((r) => {
				release = r;
			});
			const open = runTx(ctx, async (tx) => {
				await tx.insert(instanceSettings).values({ key: "k", value: "v" });
				await gate;
			});
			const read = ctx.db.select().from(instanceSettings);
			release();
			await open;
			expect(await read).toHaveLength(1);
		},
	);

	it.each(["sqlite", "postgres"] as const)(
		"counts statements, with and without transactions (%s)",
		async (dialect) => {
			const ctx = await createTestCtx({ dialect });
			const write = (c: Ctx) =>
				runTx(c, async (tx) => {
					await tx.insert(instanceSettings).values({ key: "a", value: "1" });
					await tx.insert(instanceSettings).values({ key: "b", value: "2" });
				});
			expect(
				(await countQueries(ctx, (c) => c.db.select().from(users))).queries,
			).toBe(1);
			expect((await countQueries(ctx, write)).queries).toBe(0);
			await ctx.db.delete(instanceSettings);
			expect(
				(await countQueries(ctx, write, { transactions: true })).queries,
			).toBe(2);
		},
	);

	it.each(["sqlite", "postgres"] as const)(
		"forceReadOnly refuses writes and then allows them again (%s)",
		async (dialect) => {
			const ctx = await createTestCtx({ dialect });
			await forceReadOnly(ctx, true);
			await expect(
				ctx.db.insert(instanceSettings).values({ key: "k", value: "v" }),
			).rejects.toThrow();
			await forceReadOnly(ctx, false);
			await ctx.db.insert(instanceSettings).values({ key: "k", value: "v" });
			expect(await ctx.db.select().from(instanceSettings)).toHaveLength(1);
		},
	);
});
