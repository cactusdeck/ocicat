import { PulsoError } from "@cactusdeck/pulso-shared";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { drizzleKitMigrations } from "../testing/drizzleKitFixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { type Dialect, execRaw, rowsRaw } from "./dialect";
import { migrateExtension } from "./migrate";
import { runTx } from "./tx";

// What an extension's migration may say (`db/extensionSql.ts`): one statement
// per chunk, of a head on the allow-list, naming only the extension's tables.

const FIRST = {
	tag: "0000_first",
	sql: "CREATE TABLE ext_demo_first (id text PRIMARY KEY NOT NULL, body text)",
};

const tables = async (ctx: TestCtx): Promise<string[]> =>
	(
		await rowsRaw<{ name: string }>(
			ctx.db,
			ctx.dialect === "sqlite"
				? sql`SELECT name FROM sqlite_master WHERE type IN ('table', 'view', 'trigger') ORDER BY name`
				: sql`SELECT relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm') ORDER BY relname`,
		)
	).map((r) => r.name);

/**
 * Runs `statement` as the second migration and expects it refused before
 * anything ran (not even the first one, nor the copy before migrating).
 */
async function refused(dialect: Dialect, statement: string) {
	const ctx = await createTestCtx({ dialect });
	const before = await tables(ctx);
	let copied = false;
	const err = await migrateExtension(
		ctx,
		"demo",
		[FIRST, { tag: "0001_bad", sql: statement }],
		{
			beforeApplying: async () => {
				copied = true;
			},
		},
	).then(
		() => null,
		(e: unknown) => e,
	);
	expect(err).toBeInstanceOf(PulsoError);
	expect((err as PulsoError).code).toBe("validation");
	expect((err as PulsoError).message).toContain("0001_bad");
	expect(await tables(ctx)).toEqual(before);
	expect(copied).toBe(false);
	return (err as PulsoError).message;
}

/** Runs `statement` as the second migration and expects it applied. */
async function applied(dialect: Dialect, statement: string) {
	const ctx = await createTestCtx({ dialect });
	expect(
		await migrateExtension(ctx, "demo", [
			FIRST,
			{ tag: "0001_good", sql: statement },
		]),
	).toEqual({ applied: ["0000_first", "0001_good"] });
	return ctx;
}

describe.each(["sqlite", "postgres"] as const)(
	"an extension's migration SQL on %s",
	{ timeout: 30_000 },
	(dialect) => {
		describe("one statement per chunk", () => {
			it.each([
				[
					"two CREATE without a breakpoint",
					"CREATE TABLE ext_demo_one (id text); CREATE TABLE ext_demo_two (id text);",
				],
				[
					"a second one after a line comment",
					"CREATE TABLE ext_demo_one (id text); -- next\nCREATE TABLE ext_demo_two (id text)",
				],
				[
					"a second one after a block comment",
					"CREATE TABLE ext_demo_one (id text);/* next */CREATE TABLE ext_demo_two (id text)",
				],
				[
					"a second one after a literal that holds a backslash",
					"INSERT INTO ext_demo_first (id) VALUES ('\\'); DELETE FROM ext_demo_first; --')",
				],
				[
					"a second one after a quoted name that holds a dash",
					'CREATE TABLE ext_demo_one ("a--b" text); CREATE TABLE ext_demo_two (id text)',
				],
				[
					"a second one after an empty one",
					"CREATE TABLE ext_demo_one (id text);; CREATE TABLE ext_demo_two (id text)",
				],
			])("refuses %s", async (_why, statement) => {
				expect(await refused(dialect, statement)).toMatch(
					/más de una sentencia/,
				);
			});

			it.each([
				"CREATE TABLE ext_demo_one (id text);",
				"CREATE TABLE ext_demo_one (id text); ; -- the end\n/* ; */",
				"INSERT INTO ext_demo_first (id, body) VALUES ('a', 'one; two -- three /* four')",
				"CREATE TABLE ext_demo_one (id text /* ; */, body text -- ; CREATE TABLE users\n)",
				'CREATE TABLE ext_demo_one ("semi;colon" text)',
				"INSERT INTO ext_demo_first (id, body) VALUES ('it''s;', 'x');",
			])(
				"takes semicolons in literals, names and comments: %s",
				async (statement) => {
					await applied(dialect, statement);
				},
			);

			it("names a trigger as what is refused, not the semicolons of its body", async () => {
				const message = await refused(
					dialect,
					"CREATE TRIGGER ext_demo_t AFTER INSERT ON ext_demo_first BEGIN UPDATE ext_demo_first SET body = 'x'; END;",
				);
				expect(message).toMatch(/CREATE TRIGGER/i);
				expect(message).not.toMatch(/más de una sentencia/);
			});

			it("skips a chunk that only has comments", async () => {
				const ctx = await createTestCtx({ dialect });
				expect(
					await migrateExtension(ctx, "demo", [
						{
							tag: "0000_notes",
							sql: "-- Custom SQL migration file\n--> statement-breakpoint\nCREATE TABLE ext_demo_a (id text);\n--> statement-breakpoint\n/* done */",
						},
					]),
				).toEqual({ applied: ["0000_notes"] });
				expect(await tables(ctx)).toContain("ext_demo_a");
			});
		});

		describe("only the extension's tables", () => {
			// The table of the Task 2 review (I5), each one refused on both dialects.
			it.each([
				"ALTER/**/TABLE tasks ADD COLUMN escaped text",
				"DROP TABLE IF EXISTS ext_demo_x, users2_victim",
				"CREATE UNLOGGED TABLE users2 (id text)",
				"CREATE VIRTUAL TABLE users2 USING fts5(body)",
				"CREATE VIEW users2 AS SELECT id FROM ext_demo_first",
				"CREATE TRIGGER ext_demo_t AFTER INSERT ON tasks BEGIN SELECT 1; END",
				"INSERT OR IGNORE INTO instance_settings (key, value) VALUES ('a', 'b')",
			])("refuses the review's case: %s", async (statement) => {
				await refused(dialect, statement);
			});

			it.each([
				"ALTER -- x\nTABLE tasks ADD COLUMN x text",
				"CREATE TABLE/**/users2 (id text)",
				"CREATE TABLE ext_demo_a AS SELECT * FROM users",
				"CREATE TABLE 'users2' (id text)",
				"CREATE TABLE main.ext_demo_a (id text)",
				"CREATE TABLE ext_demo_a.users2 (id text)",
				"CREATE TABLE __new_users (id text)",
				"CREATE TABLE __new_ext_other_a (id text)",
				"CREATE TABLE __new___new_ext_demo_a (id text)",
				"CREATE VIEW ext_demo_v AS SELECT id FROM users",
				"CREATE TEMP TABLE users (id text)",
				"CREATE SCHEMA other",
				"DROP INDEX IF EXISTS ext_demo_i, tasks_i",
				"DROP VIEW users2",
				"ALTER TABLE ext_demo_first RENAME TO users2",
				"ALTER TABLE __new_ext_demo_first RENAME TO users",
				"UPDATE users SET name = 'x'",
				"UPDATE OR REPLACE users SET name = 'x'",
				"DELETE FROM users",
				"REPLACE INTO users (id) VALUES ('x')",
				"WITH gone AS (SELECT 1) DELETE FROM users",
				"SELECT * INTO users2 FROM ext_demo_first",
				"TRUNCATE users",
				"PRAGMA writable_schema = ON",
				"ATTACH DATABASE ':memory:' AS x",
				"COMMIT",
				"CREATE TABLE ext_demo_a (id text) /* never closed",
				"INSERT INTO ext_demo_first (id) VALUES ('never closed)",
				"CREATE TABLE ext_demo_a (id text)\u0000; DROP TABLE users",
				"CREATE TABLE ext_demo_a (id text,﻿parent text)",
			])("refuses %j", async (statement) => {
				await refused(dialect, statement);
			});

			it.each([
				"CREATE TABLE IF NOT EXISTS ext_demo_a (id text)",
				"CREATE TABLE EXT_DEMO_A (id text)",
				'CREATE TABLE "ext_demo_a" ("references" text)',
				"CREATE TABLE ext_demo_a (id text DEFAULT 'references users') -- create table users",
				"CREATE UNIQUE INDEX IF NOT EXISTS ext_demo_i ON ext_demo_first (body)",
				"ALTER TABLE ext_demo_first RENAME COLUMN body TO content",
				"ALTER TABLE ext_demo_first RENAME TO ext_demo_second",
				"UPDATE ext_demo_first SET body = 'x' WHERE id = 'a'",
				"DELETE FROM ext_demo_first",
				"DROP TABLE IF EXISTS ext_demo_gone",
			])("takes %j", async (statement) => {
				await applied(dialect, statement);
			});
		});

		describe("no foreign key to a table that is not the extension's", () => {
			it.each([
				"CREATE TABLE ext_demo_a (user_id text REFERENCES users(id))",
				"CREATE TABLE ext_demo_a (user_id text references users)",
				'CREATE TABLE ext_demo_a (user_id text, FOREIGN KEY (user_id) REFERENCES "users"("id"))',
				"CREATE TABLE ext_demo_a (user_id text REFERENCES/**/users(id))",
				"CREATE TABLE ext_demo_a (other_id text REFERENCES ext_other_a(id))",
				"CREATE TABLE ext_demo_a (n integer DEFAULT 1REFERENCES users(id))",
				"ALTER TABLE ext_demo_first ADD COLUMN user_id text REFERENCES users(id)",
				'ALTER TABLE ext_demo_first ADD CONSTRAINT fk FOREIGN KEY (body) REFERENCES "public"."users"("id")',
			])("refuses %s", async (statement) => {
				const message = await refused(dialect, statement);
				expect(message).toContain("REFERENCES");
				expect(message).toMatch(/users|ext_other_a/);
				expect(message).toMatch(/sin clave foránea/);
			});

			it("takes one between the extension's own tables", async () => {
				await applied(
					dialect,
					"CREATE TABLE ext_demo_a (id text, first_id text REFERENCES ext_demo_first(id) ON DELETE CASCADE)",
				);
			});
		});
	},
);

describe("an extension's migration SQL, SQLite's own", () => {
	it.each([
		"CREATE TABLE `users2` (id text)",
		"CREATE TABLE [users2] (id text)",
		"CREATE TABLE ext_demo_a (user_id text REFERENCES `users`(id))",
		"CREATE TABLE ext_demo_a (user_id text REFERENCES [users](id))",
		"CREATE TABLE ext_demo_a (user_id text REFERENCES 'users'(id))",
		"CREATE TABLE ext_demo_a (id text) /* /* */; DROP TABLE users; -- */",
		// `$name(…)` is one variable for SQLite: it would hide a quote.
		"INSERT INTO ext_demo_first (id) VALUES ($a(')); DELETE FROM ext_demo_first; --')",
	])("refuses %s", async (statement) => {
		await refused("sqlite", statement);
	});

	it.each([
		"CREATE TABLE [ext_demo_a] (id text)",
		"INSERT OR IGNORE INTO ext_demo_first (id) VALUES ('a')",
		"REPLACE INTO ext_demo_first (id) VALUES ('a')",
	])("takes %s", async (statement) => {
		await applied("sqlite", statement);
	});
});

describe("an extension's migration SQL, PostgreSQL's own", {
	timeout: 30_000,
}, () => {
	it.each([
		"CREATE TABLE ext_demo_a (LIKE users) INHERITS (users)",
		"ALTER TABLE ext_demo_first INHERIT users",
		"ALTER TABLE ext_demo_first ADD COLUMN x text, SET SCHEMA pg_catalog",
		"ALTER TABLE ext_demo_first ADD CONSTRAINT users2_key UNIQUE (body)",
		"CREATE TABLE ext_demo_a (id text, CONSTRAINT users2_pk PRIMARY KEY (id))",
		"CREATE TABLE ext_demo_a (n integer GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME users2_seq))",
		'CREATE TABLE "EXT_DEMO_A" (id text)',
		"CREATE TABLE ext_demo_a (id text) -- x\r; DROP TABLE users",
		"CREATE TABLE ext_demo_a (a$$ text); DROP TABLE users; --$$",
		"INSERT INTO ext_demo_first (id) VALUES (E'\\''); DROP TABLE users; --')",
		"DO $$ BEGIN DROP TABLE users; END $$",
	])("refuses %j", async (statement) => {
		await refused("postgres", statement);
	});

	it.each([
		"INSERT INTO ext_demo_first (id, body) VALUES ('a', $x$one; DROP TABLE users$x$)",
		"CREATE TABLE ext_demo_a (id text) /* /* nested; */ still; a comment */",
		"DROP TABLE IF EXISTS ext_demo_a, ext_demo_b CASCADE",
	])("takes %j", async (statement) => {
		await applied("postgres", statement);
	});
});

describe("drizzle-kit's migrations of an extension", {
	timeout: 30_000,
}, () => {
	const count = async (ctx: TestCtx) =>
		(await rowsRaw<{ id: string }>(ctx.db, sql`SELECT id FROM ext_demo_links`))
			.length;

	it("SQLite: a generated table rebuild applies, rows and foreign key kept", async () => {
		const ctx = await createTestCtx({ dialect: "sqlite" });
		const [init, rebuild] = drizzleKitMigrations("sqlite-child");
		if (!init || !rebuild) throw new Error("missing fixtures");
		expect(rebuild.sql).toContain("__new_ext_demo_links");
		expect(rebuild.sql).toContain("PRAGMA foreign_keys=OFF");
		await migrateExtension(ctx, "demo", [init]);
		await runTx(ctx, async (tx) => {
			await execRaw(tx, sql`INSERT INTO ext_demo_items (id) VALUES ('i')`);
			await execRaw(
				tx,
				sql`INSERT INTO ext_demo_links (id, item_id, weight) VALUES ('l', 'i', '7')`,
			);
		});
		expect(await migrateExtension(ctx, "demo", [init, rebuild])).toEqual({
			applied: [rebuild.tag],
		});
		expect(
			await rowsRaw(ctx.db, sql`SELECT id, weight FROM ext_demo_links`),
		).toEqual([{ id: "l", weight: 7 }]);
		expect(await tables(ctx)).not.toContain("__new_ext_demo_links");
		// The PRAGMA lines never turn the foreign keys off.
		await expect(
			runTx(ctx, async (tx) => {
				await execRaw(
					tx,
					sql`INSERT INTO ext_demo_links (id, item_id) VALUES ('x', 'nobody')`,
				);
			}),
		).rejects.toThrow();
	});

	// Inside a transaction `PRAGMA foreign_keys=OFF` does nothing: dropping the
	// old parent would delete the children's rows through the cascade.
	it("SQLite: a generated rebuild of a cascading parent fails, deleting nothing", async () => {
		const ctx = await createTestCtx({ dialect: "sqlite" });
		const [init, rebuild] = drizzleKitMigrations("sqlite-parent");
		if (!init || !rebuild) throw new Error("missing fixtures");
		await migrateExtension(ctx, "demo", [init]);
		await runTx(ctx, async (tx) => {
			await execRaw(
				tx,
				sql`INSERT INTO ext_demo_items (id, qty) VALUES ('i', '5')`,
			);
			await execRaw(
				tx,
				sql`INSERT INTO ext_demo_links (id, item_id) VALUES ('l', 'i')`,
			);
		});
		const err = await migrateExtension(ctx, "demo", [init, rebuild]).then(
			() => null,
			(e: unknown) => e,
		);
		expect(err).toBeInstanceOf(PulsoError);
		expect((err as PulsoError).message).toContain("ext_demo_links");
		expect((err as PulsoError).message).toMatch(/borraría/);
		expect(await count(ctx)).toBe(1);
		expect(await tables(ctx)).not.toContain("__new_ext_demo_items");
	});

	it("SQLite: the same rebuild applies when no table points at it", async () => {
		const ctx = await createTestCtx({ dialect: "sqlite" });
		const [init, rebuild, dropLinks] = drizzleKitMigrations("sqlite-parent");
		if (!init || !rebuild || !dropLinks) throw new Error("missing fixtures");
		expect(
			await migrateExtension(ctx, "demo", [init, dropLinks, rebuild]),
		).toEqual({ applied: [init.tag, dropLinks.tag, rebuild.tag] });
		expect(await tables(ctx)).toContain("ext_demo_items");
	});

	it("PostgreSQL: generated creation, changes and drop apply", async () => {
		const ctx = await createTestCtx({ dialect: "postgres" });
		const list = drizzleKitMigrations("postgres");
		expect(await migrateExtension(ctx, "demo", list)).toEqual({
			applied: list.map((m) => m.tag),
		});
		const names = await tables(ctx);
		expect(names).toContain("ext_demo_items");
		expect(names).not.toContain("ext_demo_links");
	});

	it("PostgreSQL refuses SQLite's rebuild lines", async () => {
		await refused("postgres", "PRAGMA foreign_keys=OFF");
		await refused("postgres", "CREATE TABLE __new_ext_demo_a (id text)");
	});
});
