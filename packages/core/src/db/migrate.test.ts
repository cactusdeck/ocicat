import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	createTestCtx,
	openPgliteTestDb,
	openTestDb,
} from "../testing/harness";
import { asDb, execRaw } from "./dialect";
import {
	knownMigrationTags,
	MIGRATIONS,
	migrate,
	pendingMigrations,
} from "./migrate";
import { migrations } from "./migrations.generated";
import { memberships, teams, users, workspaces } from "./schema";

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
			sql`INSERT INTO __pulso_migrations (tag, applied_at) VALUES ('9999_future', 1)`,
		);
		const err = await migrate(ctx.db).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(PulsoError);
		expect((err as PulsoError).code).toBe("conflict");
		expect((err as PulsoError).message).toContain("más nueva");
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
		await expect(pendingMigrations(db)).rejects.toBeInstanceOf(PulsoError);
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
				sql`SELECT tag FROM __pulso_migrations ORDER BY tag`,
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
				sql`SELECT data_type FROM information_schema.columns WHERE table_name = '__pulso_migrations' AND column_name = 'applied_at'`,
			),
		).toEqual([{ data_type: "bigint" }]);
	});

	it("rejects a database that has a migration this code does not know", async () => {
		const pg = await emptyPg();
		await migrate(pg.db);
		await pg.rows(
			sql`INSERT INTO __pulso_migrations (tag, applied_at) VALUES ('9999_future', ${Date.now()})`,
		);
		const err = await migrate(pg.db).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(PulsoError);
		expect((err as PulsoError).code).toBe("conflict");
		expect((err as PulsoError).details).toEqual({ unknown: ["9999_future"] });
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
