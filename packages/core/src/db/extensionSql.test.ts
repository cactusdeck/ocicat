import { OcicatError } from "@ocicat/shared";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { drizzleKitMigrations } from "../testing/drizzleKitFixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { type Dialect, execRaw, rowsRaw } from "./dialect";
import { migrateExtension, pendingMigrations } from "./migrate";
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
	expect(err).toBeInstanceOf(OcicatError);
	expect((err as OcicatError).code).toBe("validation");
	expect((err as OcicatError).message).toContain("0001_bad");
	expect(await tables(ctx)).toEqual(before);
	expect(copied).toBe(false);
	return (err as OcicatError).text.es;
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
				"CREATE TABLE ext_demo_a (id text,\uFEFFparent text)",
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
		expect(err).toBeInstanceOf(OcicatError);
		expect((err as OcicatError).message).toContain("ext_demo_links");
		expect((err as OcicatError).text.es).toMatch(/borraría/);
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

// The re-review of round 1 (task 2), with its own statements.
describe("what the re-review got through", { timeout: 30_000 }, () => {
	/** A parent table that is not the extension's, with one row. */
	async function withVictim(dialect: Dialect) {
		const ctx = await createTestCtx({ dialect });
		await runTx(ctx, async (tx) => {
			await execRaw(tx, sql`CREATE TABLE victim (id text PRIMARY KEY)`);
			await execRaw(tx, sql`INSERT INTO victim (id) VALUES ('v')`);
		});
		const before = await tables(ctx);
		return {
			ctx,
			/** Refused as `validation`, with nothing created and the row in place. */
			async refuses(statement: string) {
				const err = await migrateExtension(ctx, "demo", [
					FIRST,
					{ tag: "0001_bad", sql: statement },
				]).then(
					() => null,
					(e: unknown) => e,
				);
				expect(err).toBeInstanceOf(OcicatError);
				expect((err as OcicatError).code).toBe("validation");
				expect(await tables(ctx)).toEqual(before);
				expect(await rowsRaw(ctx.db, sql`SELECT id FROM victim`)).toEqual([
					{ id: "v" },
				]);
				return (err as OcicatError).text.es;
			},
		};
	}

	it("SQLite: `#a(…)` is a variable that hid a second statement", async () => {
		const w = await withVictim("sqlite");
		expect(
			await w.refuses(
				"INSERT INTO ext_demo_first (id) VALUES (#a(')); CREATE TABLE ext_demo_two (id text); --')",
			),
		).toMatch(/parámetro/);
	});

	it.each([
		"CREATE TABLE ext_demo_a (id) AS WITH d AS (DELETE FROM victim RETURNING id) SELECT id FROM d",
		"CREATE TABLE ext_demo_a (id) AS WITH d AS (UPDATE victim SET id = 'w' RETURNING id) SELECT id FROM d",
		"CREATE TABLE ext_demo_a (id) AS WITH d AS (DELETE FROM __ocicat_migrations RETURNING tag) SELECT tag FROM d",
		"CREATE TABLE ext_demo_a (id) AS SELECT id FROM victim",
	])(
		"PostgreSQL: no CREATE TABLE … AS behind a column list: %s",
		async (statement) => {
			const w = await withVictim("postgres");
			expect(await w.refuses(statement)).toMatch(/CREATE TABLE/);
			expect(await pendingMigrations(w.ctx.db)).toEqual([]);
		},
	);

	it("SQLite refuses AS behind a column list as well", async () => {
		const w = await withVictim("sqlite");
		await w.refuses("CREATE TABLE ext_demo_a (id) AS SELECT id FROM victim");
	});

	it.each([
		'ALTER TABLE ext_demo_first ADD CONSTRAINT U&"victim2" UNIQUE (body)',
		'CREATE TABLE ext_demo_a (id text, CONSTRAINT U&"victim2" PRIMARY KEY (id))',
	])('PostgreSQL: no U&"…" names: %s', async (statement) => {
		const w = await withVictim("postgres");
		expect(await w.refuses(statement)).toContain('U&"');
	});

	// PostgreSQL 14 reads `0xa$$` as 0 and the alias `xa$$`; 16, as a number and a quote.
	it("PostgreSQL: a quote glued to a number does not hide a second statement", async () => {
		const w = await withVictim("postgres");
		await w.refuses(
			"INSERT INTO ext_demo_first (id) SELECT 0xa$$; DELETE FROM victim; --$$",
		);
	});

	describe.each(["sqlite", "postgres"] as const)("on %s", (dialect) => {
		it.each([
			"CREATE TABLE ext_demo_a (u text DEFAULT 0x1REFERENCES victim(id) ON DELETE CASCADE)",
			"CREATE TABLE ext_demo_a (u text DEFAULT 1e1REFERENCES victim(id))",
		])("a keyword glued to a number is seen: %s", async (statement) => {
			const w = await withVictim(dialect);
			const message = await w.refuses(statement);
			expect(message).toContain("REFERENCES");
			expect(message).toContain("victim");
		});

		it("hex, decimal and exponent numbers still apply", async () => {
			await applied(
				dialect,
				"INSERT INTO ext_demo_first (id, body) SELECT 'a', 'x' WHERE 1.5e1 > .5 AND 2e+1 > 1.",
			);
		});

		it("refuses a repeated tag before applying anything", async () => {
			const ctx = await createTestCtx({ dialect });
			const before = await tables(ctx);
			let copied = false;
			const err = await migrateExtension(
				ctx,
				"demo",
				[
					{ tag: "0", sql: "CREATE TABLE ext_demo_one (id text)" },
					{ tag: "0", sql: "CREATE TABLE ext_demo_two (id text)" },
				],
				{
					beforeApplying: async () => {
						copied = true;
					},
				},
			).then(
				() => null,
				(e: unknown) => e,
			);
			expect(err).toBeInstanceOf(OcicatError);
			expect((err as OcicatError).code).toBe("validation");
			expect((err as OcicatError).text.es).toContain("repetid");
			expect(await tables(ctx)).toEqual(before);
			expect(copied).toBe(false);
		});
	});

	describe("a replaced parent of a cascade, without the PRAGMA", () => {
		const schema = {
			tag: "0000_schema",
			sql: "CREATE TABLE ext_demo_other (id text)\n--> statement-breakpoint\nCREATE TABLE ext_demo_parent (id text PRIMARY KEY)\n--> statement-breakpoint\nCREATE TABLE ext_demo_child (id text, parent_id text REFERENCES ext_demo_parent(id) ON DELETE CASCADE)",
		};
		const migration = (...statements: string[]) => ({
			tag: "0001_replace",
			sql: statements.join("\n--> statement-breakpoint\n"),
		});

		it.each([
			[
				"create __new_, copy, drop, rename",
				[
					"CREATE TABLE __new_ext_demo_parent (id text PRIMARY KEY, body text)",
					"INSERT INTO __new_ext_demo_parent (id) SELECT id FROM ext_demo_parent",
					"DROP TABLE ext_demo_parent",
					"ALTER TABLE __new_ext_demo_parent RENAME TO ext_demo_parent",
				],
			],
			[
				"rename away, create, copy, drop",
				[
					"ALTER TABLE ext_demo_parent RENAME TO ext_demo_parent_old",
					"CREATE TABLE ext_demo_parent (id text PRIMARY KEY, body text)",
					"INSERT INTO ext_demo_parent (id) SELECT id FROM ext_demo_parent_old",
					"DROP TABLE ext_demo_parent_old",
				],
			],
			[
				"copy to a table that was there, drop",
				[
					"INSERT INTO ext_demo_other (id) SELECT id FROM ext_demo_parent",
					"DROP TABLE ext_demo_parent",
				],
			],
			[
				"copy to a new table, drop",
				[
					"CREATE TABLE ext_demo_parent2 (id text PRIMARY KEY)",
					"INSERT INTO ext_demo_parent2 (id) SELECT id FROM ext_demo_parent",
					"DROP TABLE ext_demo_parent",
				],
			],
		])("SQLite, %s: fails and rolls back", async (_shape, statements) => {
			const ctx = await createTestCtx({ dialect: "sqlite" });
			await migrateExtension(ctx, "demo", [schema]);
			await runTx(ctx, async (tx) => {
				await execRaw(tx, sql`INSERT INTO ext_demo_parent (id) VALUES ('p')`);
				await execRaw(
					tx,
					sql`INSERT INTO ext_demo_child (id, parent_id) VALUES ('c', 'p')`,
				);
			});
			const before = await tables(ctx);
			const err = await migrateExtension(ctx, "demo", [
				schema,
				migration(...statements),
			]).then(
				() => null,
				(e: unknown) => e,
			);
			expect(err).toBeInstanceOf(OcicatError);
			expect((err as OcicatError).message).toContain("ext_demo_child");
			expect((err as OcicatError).text.es).toMatch(/borraría/);
			expect(await tables(ctx)).toEqual(before);
			expect(
				await rowsRaw(ctx.db, sql`SELECT id, parent_id FROM ext_demo_child`),
			).toEqual([{ id: "c", parent_id: "p" }]);
			expect(await pendingMigrations(ctx.db)).toEqual([]);
			// Not recorded: the same migration is still to do.
			expect(
				await rowsRaw(ctx.db, sql`SELECT tag FROM __ocicat_ext_migrations`),
			).toEqual([{ tag: "0000_schema" }]);
		});

		it.each(["sqlite", "postgres"] as const)(
			"%s: replacing a table nothing points at still applies",
			async (dialect) => {
				await applied(
					dialect,
					"CREATE TABLE ext_demo_next (id text)\n--> statement-breakpoint\nDROP TABLE ext_demo_first\n--> statement-breakpoint\nALTER TABLE ext_demo_next RENAME TO ext_demo_first",
				);
			},
		);
	});
});
