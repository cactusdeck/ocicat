import { OcicatError } from "@ocicat/shared";
import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	createTestCtx,
	openPgliteTestDb,
	openTestDb,
} from "../testing/harness";
import { asDb, execRaw, rowsRaw } from "./dialect";
import {
	knownMigrationTags,
	MIGRATIONS,
	type Migration,
	migrate,
	migrateExtension,
	pendingMigrations,
} from "./migrate";
import { migrations } from "./migrations.generated";
import { memberships, teams, users, workspaces } from "./schema";
import { runTx } from "./tx";

const user = (id: string, email: string | null) => ({
	id,
	kind: "person" as const,
	email,
	name: id,
	locale: "es",
	theme: "system",
	isInstanceAdmin: false,
	createdAt: 0,
});

describe("migrate", () => {
	it("is already applied by the harness and a further call applies nothing", async () => {
		const ctx = await createTestCtx();
		expect(await pendingMigrations(ctx.db)).toEqual([]);
		expect(await migrate(ctx.db)).toEqual({ applied: [] });
	});

	it("knownMigrationTags lists the embedded tags, oldest first, in an order that sorts by name", () => {
		const tags = knownMigrationTags();
		expect(tags).toEqual(migrations.map((m) => m.tag));
		expect(tags.length).toBeGreaterThan(0);
		expect([...tags].sort()).toEqual(tags);
	});

	it("returns the applied tags on an empty database", async () => {
		const db = await openTestDb();
		expect(await pendingMigrations(db)).toEqual(migrations.map((m) => m.tag));
		expect(await migrate(db)).toEqual({
			applied: migrations.map((m) => m.tag),
		});
		expect(await migrate(db)).toEqual({ applied: [] });
	});

	it("rejects a database that has a migration this code does not know", async () => {
		const ctx = await createTestCtx();
		await execRaw(
			ctx.db,
			sql`INSERT INTO __ocicat_migrations (tag, applied_at) VALUES ('9999_future', 1)`,
		);
		const err = await migrate(ctx.db).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(OcicatError);
		expect((err as OcicatError).code).toBe("conflict");
		expect((err as OcicatError).text.es).toContain("más nueva");
	});
});

describe("migrate with an injected list", () => {
	it("uses the given list instead of the embedded one", async () => {
		const db = await openTestDb();
		const list = [
			{ tag: "0000_a", sql: "CREATE TABLE a (id text)" },
			{ tag: "0001_b", sql: "CREATE TABLE b (id text)" },
		];
		expect(await pendingMigrations(db, list)).toEqual(["0000_a", "0001_b"]);
		expect(await migrate(db, { migrations: list })).toEqual({
			applied: ["0000_a", "0001_b"],
		});
		expect(await pendingMigrations(db, list)).toEqual([]);
		// the embedded tags are unknown to this list
		await expect(pendingMigrations(db)).rejects.toBeInstanceOf(OcicatError);
	});
});

describe("migrate on SQLite never cascades through a replaced table", () => {
	// Inside the migration's transaction `PRAGMA foreign_keys=OFF` does nothing:
	// dropping a parent table there deletes or empties its children's rows.
	const PARENT_AND_CHILD: Migration = {
		tag: "0000_parent_child",
		sql: [
			"CREATE TABLE `parents` (`id` text PRIMARY KEY NOT NULL, `name` text NOT NULL);",
			"CREATE TABLE `children` (`id` text PRIMARY KEY NOT NULL, `parent_id` text NOT NULL REFERENCES `parents`(`id`) ON DELETE cascade);",
		].join("\n--> statement-breakpoint\n"),
	};
	// What drizzle-kit writes to change a column of `parents`.
	const REBUILD: Migration = {
		tag: "0001_rebuild_parents",
		sql: [
			"PRAGMA foreign_keys=OFF;",
			"CREATE TABLE `__new_parents` (`id` text PRIMARY KEY NOT NULL, `name` text NOT NULL, `note` text);",
			"INSERT INTO `__new_parents`(`id`, `name`) SELECT `id`, `name` FROM `parents`;",
			"DROP TABLE `parents`;",
			"ALTER TABLE `__new_parents` RENAME TO `parents`;",
			"PRAGMA foreign_keys=ON;",
		].join("\n--> statement-breakpoint\n"),
	};

	it("refuses a migration whose DROP TABLE would cascade, and applies nothing of it", async () => {
		const db = await openTestDb();
		await migrate(db, { migrations: [PARENT_AND_CHILD] });
		await execRaw(db, sql`INSERT INTO parents (id, name) VALUES ('p', 'P')`);
		await execRaw(
			db,
			sql`INSERT INTO children (id, parent_id) VALUES ('c', 'p')`,
		);
		const out = await migrate(db, {
			migrations: [PARENT_AND_CHILD, REBUILD],
		}).then(
			() => null,
			(e: unknown) => e,
		);
		expect(out).toBeInstanceOf(OcicatError);
		expect((out as OcicatError).message).toMatch(/0001_rebuild_parents/);
		expect((out as OcicatError).message).toMatch(/children/);
		expect(await rowsRaw(db, sql`SELECT id FROM children`)).toEqual([
			{ id: "c" },
		]);
		expect(
			await rowsRaw(db, sql`SELECT tag FROM __ocicat_migrations ORDER BY tag`),
		).toEqual([{ tag: "0000_parent_child" }]);
	});

	it("lets a table without such children be replaced", async () => {
		const db = await openTestDb();
		const lonely: Migration = {
			tag: "0000_lonely",
			sql: "CREATE TABLE `parents` (`id` text PRIMARY KEY NOT NULL, `name` text NOT NULL);",
		};
		await migrate(db, { migrations: [lonely] });
		await execRaw(db, sql`INSERT INTO parents (id, name) VALUES ('p', 'P')`);
		expect(await migrate(db, { migrations: [lonely, REBUILD] })).toEqual({
			applied: ["0001_rebuild_parents"],
		});
		expect(await rowsRaw(db, sql`SELECT id, note FROM parents`)).toEqual([
			{ id: "p", note: null },
		]);
	});

	it("no migration Ocicat ships turns foreign keys off (it would not work there)", () => {
		const offenders = MIGRATIONS.sqlite
			.filter((m) => /PRAGMA\s+foreign_keys/i.test(m.sql))
			.map((m) => m.tag);
		expect(offenders).toEqual([]);
	});
});

describe("migrate on PostgreSQL", () => {
	/** An empty PGlite: `pg` to look inside, `db` for the code under test. */
	const emptyPg = async () => {
		const pg = await openPgliteTestDb({ migrate: false });
		const rows = async <T>(query: SQL) => (await pg.execute(query)).rows as T[];
		return { db: asDb(pg), rows };
	};
	type Pg = Awaited<ReturnType<typeof emptyPg>>;
	const tagsIn = async ({ rows }: Pg) =>
		(
			await rows<{ tag: string }>(
				sql`SELECT tag FROM __ocicat_migrations ORDER BY tag`,
			)
		).map((r) => r.tag);

	it("applies the PostgreSQL list (the same tags) to an empty database, then nothing", async () => {
		const pg = await emptyPg();
		const tags = MIGRATIONS.postgres.map((m) => m.tag);
		expect(tags).toEqual(knownMigrationTags());
		expect(await pendingMigrations(pg.db)).toEqual(tags);
		expect(await migrate(pg.db)).toEqual({ applied: tags });
		expect(await migrate(pg.db)).toEqual({ applied: [] });
		expect(await pendingMigrations(pg.db)).toEqual([]);
		expect(await tagsIn(pg)).toEqual(tags);
		// The schema is really there: a table of the latest migration.
		expect(await pg.rows(sql`SELECT id FROM import_jobs`)).toEqual([]);
	});

	it("keeps applied_at as a bigint (Date.now() overflows a PostgreSQL integer)", async () => {
		const pg = await emptyPg();
		await migrate(pg.db, { migrations: [{ tag: "0000_a", sql: "" }] });
		expect(
			await pg.rows(
				sql`SELECT data_type FROM information_schema.columns WHERE table_name = '__ocicat_migrations' AND column_name = 'applied_at'`,
			),
		).toEqual([{ data_type: "bigint" }]);
	});

	it("rejects a database that has a migration this code does not know", async () => {
		const pg = await emptyPg();
		await migrate(pg.db);
		await pg.rows(
			sql`INSERT INTO __ocicat_migrations (tag, applied_at) VALUES ('9999_future', ${Date.now()})`,
		);
		const err = await migrate(pg.db).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(OcicatError);
		expect((err as OcicatError).code).toBe("conflict");
		expect((err as OcicatError).details).toEqual({ unknown: ["9999_future"] });
	});

	it("leaves no table and no tag behind when a migration fails half way", async () => {
		const pg = await emptyPg();
		const list = [
			{ tag: "0000_a", sql: "CREATE TABLE a (id text)" },
			{
				tag: "0001_b",
				sql: "CREATE TABLE b (id text);\n--> statement-breakpoint\nCREATE TABLE b (id text);",
			},
		];
		await expect(migrate(pg.db, { migrations: list })).rejects.toThrow();
		expect(await tagsIn(pg)).toEqual(["0000_a"]);
		expect(
			await pg.rows(
				sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('a', 'b')`,
			),
		).toEqual([{ table_name: "a" }]);
		expect(await pendingMigrations(pg.db, list)).toEqual(["0001_b"]);
	});
});

describe.each(["sqlite", "postgres"] as const)(
	"bookkeeping tables on %s",
	{ timeout: 30_000 },
	(dialect) => {
		it("a new database keeps its bookkeeping in __ocicat_migrations and __ocicat_ext_migrations only", async () => {
			const ctx = await createTestCtx({ dialect });
			await migrateExtension(ctx, "demo", [
				{
					tag: "0000_a",
					sql: "CREATE TABLE ext_demo_a (id text PRIMARY KEY NOT NULL);",
				},
			]);
			const names = (
				await rowsRaw<{ n: string }>(
					ctx.db,
					dialect === "sqlite"
						? sql`SELECT name AS n FROM sqlite_master WHERE type = 'table'`
						: sql`SELECT table_name AS n FROM information_schema.tables WHERE table_schema = current_schema()`,
				)
			).map((r) => r.n);
			expect(names.filter((n) => n.startsWith("__")).sort()).toEqual([
				"__ocicat_ext_migrations",
				"__ocicat_migrations",
			]);
		});
	},
);

describe("database behaviour", () => {
	it("rolls back an async transaction that throws", async () => {
		const { db } = await createTestCtx();
		await expect(
			db.transaction(async (tx) => {
				await tx.insert(users).values(user("u1", "a@example.com"));
				throw new Error("x");
			}),
		).rejects.toThrow("x");
		expect(await db.select().from(users)).toEqual([]);
	});

	it("commits an async transaction that completes", async () => {
		const { db } = await createTestCtx();
		await db.transaction(async (tx) => {
			await tx.insert(users).values(user("u1", "a@example.com"));
		});
		expect(await db.select().from(users)).toHaveLength(1);
	});

	it("rejects two users with the same email", async () => {
		const { db } = await createTestCtx();
		await db.insert(users).values(user("u1", "a@example.com"));
		await expect(
			db.insert(users).values(user("u2", "a@example.com")),
		).rejects.toThrow();
	});

	it("allows many users without email (agents)", async () => {
		const { db } = await createTestCtx();
		await db.insert(users).values(user("u1", null));
		await db.insert(users).values(user("u2", null));
		expect(await db.select().from(users)).toHaveLength(2);
	});

	it("keeps foreign keys enforced after a transaction", async () => {
		const { db } = await createTestCtx();
		await db.transaction(async (tx) => {
			await tx.insert(users).values(user("u1", "a@example.com"));
		});
		await expect(
			db.insert(memberships).values({
				workspaceId: "nope",
				userId: "u1",
				role: "member",
				createdAt: 0,
			}),
		).rejects.toThrow();
	});

	it("enforces foreign keys and cascades workspace deletion", async () => {
		const { db } = await createTestCtx();
		await db.insert(users).values(user("u1", "a@example.com"));
		await db
			.insert(workspaces)
			.values({ id: "w1", slug: "w1", name: "W1", createdAt: 0 });
		await db
			.insert(memberships)
			.values({ workspaceId: "w1", userId: "u1", role: "owner", createdAt: 0 });
		await db
			.insert(teams)
			.values({ id: "t1", workspaceId: "w1", name: "T", createdAt: 0 });
		await expect(
			db.insert(memberships).values({
				workspaceId: "nope",
				userId: "u1",
				role: "member",
				createdAt: 0,
			}),
		).rejects.toThrow();

		await db.delete(workspaces).where(eq(workspaces.id, "w1"));
		expect(await db.select().from(memberships)).toEqual([]);
		expect(await db.select().from(teams)).toEqual([]);
		expect(await db.select().from(users)).toHaveLength(1);
	});
});

describe.each(["sqlite", "postgres"] as const)(
	"migrateExtension on %s",
	{ timeout: 30_000 },
	(dialect) => {
		const notes = {
			tag: "0000_notes",
			sql: "CREATE TABLE ext_demo_notes (id text PRIMARY KEY NOT NULL, body text NOT NULL);\n--> statement-breakpoint\nCREATE INDEX ext_demo_notes_body ON ext_demo_notes (body);",
		};
		const extra = {
			tag: "0001_extra",
			sql: "ALTER TABLE ext_demo_notes ADD COLUMN extra text;",
		};
		const ctxOf = () => createTestCtx({ dialect });
		type C = Awaited<ReturnType<typeof ctxOf>>;
		const tagsOf = async (ctx: C, ext = "demo") =>
			(
				await rowsRaw<{ tag: string }>(
					ctx.db,
					sql`SELECT tag FROM __ocicat_ext_migrations WHERE ext = ${ext} ORDER BY tag`,
				)
			).map((r) => r.tag);
		const tableExists = async (ctx: C, name: string) =>
			(
				await rowsRaw<{ n: string }>(
					ctx.db,
					dialect === "sqlite"
						? sql`SELECT name AS n FROM sqlite_master WHERE type = 'table' AND name = ${name}`
						: sql`SELECT tablename AS n FROM pg_tables WHERE schemaname = 'public' AND tablename = ${name}`,
				)
			).length === 1;

		it("creates its own control table, applies the list in order, then nothing", async () => {
			const ctx = await ctxOf();
			expect(await migrateExtension(ctx, "demo", [notes, extra])).toEqual({
				applied: ["0000_notes", "0001_extra"],
			});
			expect(await tagsOf(ctx)).toEqual(["0000_notes", "0001_extra"]);
			// Both migrations really ran: the column of the second one is there.
			await execRaw(
				ctx.db,
				sql`INSERT INTO ext_demo_notes (id, body, extra) VALUES ('n1', 'b', 'x')`,
			);
			expect(await migrateExtension(ctx, "demo", [notes, extra])).toEqual({
				applied: [],
			});
			// Community still boots: its own control table never sees these tags.
			expect(await pendingMigrations(ctx.db)).toEqual([]);
			expect(await migrate(ctx.db)).toEqual({ applied: [] });
		});

		it("keeps applied_at as the clock's instant (a bigint on PostgreSQL)", async () => {
			const ctx = await ctxOf();
			await migrateExtension(ctx, "demo", [notes]);
			expect(
				await rowsRaw<{ at: number }>(
					ctx.db,
					sql`SELECT applied_at AS at FROM __ocicat_ext_migrations`,
				),
			).toEqual([{ at: ctx.now() }]);
		});

		it("applies a migration atomically: one that fails half way leaves nothing of it", async () => {
			const ctx = await ctxOf();
			const broken = {
				tag: "0001_broken",
				sql: "CREATE TABLE ext_demo_half (id text);\n--> statement-breakpoint\nCREATE TABLE ext_demo_half (id text);",
			};
			await expect(
				migrateExtension(ctx, "demo", [notes, broken]),
			).rejects.toThrow();
			expect(await tagsOf(ctx)).toEqual(["0000_notes"]);
			expect(await tableExists(ctx, "ext_demo_half")).toBe(false);
			// The write queue is free again.
			await runTx(ctx, async (tx) => {
				await execRaw(
					tx,
					sql`INSERT INTO ext_demo_notes (id, body) VALUES ('n1', 'b')`,
				);
			});
		});

		it("refuses data of a newer version of the extension (a tag the list does not know)", async () => {
			const ctx = await ctxOf();
			await migrateExtension(ctx, "demo", [notes, extra]);
			const before: string[] = [];
			const err = await migrateExtension(ctx, "demo", [notes], {
				beforeApplying: async () => void before.push("x"),
			}).catch((e: unknown) => e);
			expect(err).toBeInstanceOf(OcicatError);
			expect((err as OcicatError).code).toBe("conflict");
			expect((err as OcicatError).text.es).toContain(
				"datos de una versión más nueva del módulo",
			);
			expect((err as OcicatError).details).toEqual({ unknown: ["0001_extra"] });
			expect(before).toEqual([]);
		});

		it("keeps each extension's tags apart", async () => {
			const ctx = await ctxOf();
			await migrateExtension(ctx, "demo", [notes]);
			const other = {
				tag: "0000_notes",
				sql: "CREATE TABLE ext_demox_notes (id text);",
			};
			expect(await migrateExtension(ctx, "demox", [other])).toEqual({
				applied: ["0000_notes"],
			});
			expect(await tagsOf(ctx, "demox")).toEqual(["0000_notes"]);
			expect(await migrateExtension(ctx, "demo", [notes, extra])).toEqual({
				applied: ["0001_extra"],
			});
		});

		it("calls beforeApplying once, before the first migration, only when something is pending", async () => {
			const ctx = await ctxOf();
			const calls: boolean[] = [];
			const beforeApplying = async () => {
				calls.push(await tableExists(ctx, "ext_demo_notes"));
			};
			await migrateExtension(ctx, "demo", [notes, extra], { beforeApplying });
			expect(calls).toEqual([false]);
			await migrateExtension(ctx, "demo", [notes, extra], { beforeApplying });
			expect(calls).toEqual([false]);
		});

		it("a beforeApplying that fails applies nothing", async () => {
			const ctx = await ctxOf();
			await expect(
				migrateExtension(ctx, "demo", [notes], {
					beforeApplying: async () => {
						throw new Error("no backup");
					},
				}),
			).rejects.toThrow("no backup");
			expect(await tableExists(ctx, "ext_demo_notes")).toBe(false);
		});

		it.each([
			"CREATE TABLE tasks_extra (id text)",
			'CREATE TABLE IF NOT EXISTS "users2" (id text)',
			"ALTER TABLE tasks ADD COLUMN x text",
			"ALTER TABLE ext_demo_notes RENAME TO notes",
			"DROP TABLE users",
			"CREATE INDEX ext_demo_i ON tasks (id)",
			"CREATE UNIQUE INDEX tasks_x ON ext_demo_notes (id)",
			"INSERT INTO users (id) VALUES ('x')",
			'CREATE TABLE "public"."ext_demo_y" (id text)',
			"CREATE TABLE ext_demox (id text)",
		])(
			"refuses a statement on a table that is not ext_<id>_*: %s",
			async (statement) => {
				const ctx = await ctxOf();
				const err = await migrateExtension(ctx, "demo", [
					notes,
					{ tag: "0001_bad", sql: statement },
				]).catch((e: unknown) => e);
				expect(err).toBeInstanceOf(OcicatError);
				expect((err as OcicatError).code).toBe("validation");
				// Checked before anything runs.
				expect(await tableExists(ctx, "ext_demo_notes")).toBe(false);
			},
		);

		it("refuses an invalid id, a hyphenated one too", async () => {
			const ctx = await ctxOf();
			await expect(
				migrateExtension(ctx, "Demo!", [notes]),
			).rejects.toBeInstanceOf(OcicatError);
			const own = { tag: "0000_a", sql: "CREATE TABLE ext_my_ext_a (id text)" };
			await expect(
				migrateExtension(ctx, "my-ext", [own]),
			).rejects.toBeInstanceOf(OcicatError);
			expect(await tableExists(ctx, "ext_my_ext_a")).toBe(false);
			const plain = {
				tag: "0000_a",
				sql: "CREATE TABLE ext_myext_a (id text)",
			};
			expect(await migrateExtension(ctx, "myext", [plain])).toEqual({
				applied: ["0000_a"],
			});
		});
	},
);
