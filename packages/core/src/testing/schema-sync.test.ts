import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	generateSQLiteDrizzleJson,
	generateSQLiteMigration,
} from "drizzle-kit/api";
import { getTableName, is } from "drizzle-orm";
import { PgTable, getTableConfig as pgTableConfig } from "drizzle-orm/pg-core";
import {
	SQLiteTable,
	getTableConfig as sqliteTableConfig,
} from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import * as pgSchema from "../db/schema.pg";

// Fails when schema.ts changed without a migration: run `pnpm db:generate`.
it("schema.ts and the latest migration snapshot agree", async () => {
	const meta = join(
		fileURLToPath(import.meta.url),
		"../../../migrations/sqlite/meta",
	);
	const journal = JSON.parse(
		readFileSync(join(meta, "_journal.json"), "utf8"),
	) as { entries: { idx: number }[] };
	const last = journal.entries.at(-1);
	if (!last) throw new Error("The migration journal has no entries");
	const tag = String(last.idx).padStart(4, "0");
	const snapshot = JSON.parse(
		readFileSync(join(meta, `${tag}_snapshot.json`), "utf8"),
	) as { id: string };

	const current = await generateSQLiteDrizzleJson(schema, snapshot.id);
	const statements = await generateSQLiteMigration(
		snapshot as Parameters<typeof generateSQLiteMigration>[0],
		current,
	);
	expect(statements).toEqual([]);
});

/** Text compared byte by byte in PostgreSQL, as SQLite compares it. */
const PG_TEXT = 'text COLLATE "C"';

type Shape = {
	columns: Record<
		string,
		{
			type: string;
			notNull: boolean;
			default: unknown;
			primary: boolean;
			unique: string | null;
		}
	>;
	primaryKeys: string[][];
	indexes: { name: string; unique: boolean; columns: string[] }[];
	uniques: { name: string; columns: string[] }[];
	foreignKeys: {
		name: string;
		columns: string[];
		foreignTable: string;
		foreignColumns: string[];
		onDelete: string;
	}[];
};

/** The logical type of a column: what both dialects must agree on. */
function sqliteType(columnType: string): string {
	const types: Record<string, string> = {
		SQLiteText: "text",
		SQLiteInteger: "integer",
		SQLiteBoolean: "boolean",
		SQLiteReal: "real",
	};
	return types[columnType] ?? `unexpected ${columnType}`;
}

function pgType(columnType: string, sqlType: string): string {
	if (columnType === "PgCustomColumn" && sqlType === PG_TEXT) return "text";
	const types: Record<string, string> = {
		// `bigint` with `mode: "number"`: SQLite integers hold 64 bits.
		PgBigInt53: "integer",
		PgBoolean: "boolean",
		// float8: `real` is float4 in PostgreSQL and would lose precision.
		PgDoublePrecision: "real",
	};
	return types[columnType] ?? `unexpected ${columnType} (${sqlType})`;
}

const byName = <T extends { name: string }>(list: T[]) =>
	[...list].sort((a, b) => (a.name < b.name ? -1 : 1));

type AnyConfig =
	| ReturnType<typeof sqliteTableConfig>
	| ReturnType<typeof pgTableConfig>;

function shapeOf(
	config: AnyConfig,
	typeOf: (columnType: string, sqlType: string) => string,
): Shape {
	return {
		columns: Object.fromEntries(
			config.columns.map((c) => [
				c.name,
				{
					type: typeOf(c.columnType, c.getSQLType()),
					notNull: c.notNull,
					default: c.default,
					primary: c.primary,
					unique: c.isUnique ? (c.uniqueName ?? null) : null,
				},
			]),
		),
		primaryKeys: config.primaryKeys.map((pk) => pk.columns.map((c) => c.name)),
		indexes: byName(
			config.indexes.map((i) => ({
				name: i.config.name ?? "",
				unique: i.config.unique,
				columns: i.config.columns.map((c) =>
					c && "name" in c ? String(c.name) : "?",
				),
			})),
		),
		uniques: byName(
			config.uniqueConstraints.map((u) => ({
				name: u.getName() ?? "",
				columns: u.columns.map((c) => c.name),
			})),
		),
		foreignKeys: byName(
			config.foreignKeys.map((fk) => {
				const ref = fk.reference();
				return {
					name: fk.getName(),
					columns: ref.columns.map((c) => c.name),
					foreignTable: getTableName(ref.foreignTable),
					foreignColumns: ref.foreignColumns.map((c) => c.name),
					onDelete: fk.onDelete ?? "no action",
				};
			}),
		),
	};
}

const sqliteTables = new Map(
	Object.values(schema as Record<string, unknown>)
		.filter((t): t is SQLiteTable => is(t, SQLiteTable))
		.map((t) => [getTableName(t), sqliteTableConfig(t)] as const),
);
const pgTables = new Map(
	Object.values(pgSchema as Record<string, unknown>)
		.filter((t): t is PgTable => is(t, PgTable))
		.map((t) => [getTableName(t), pgTableConfig(t)] as const),
);

// schema.pg.ts mirrors schema.ts for PostgreSQL: same tables, columns,
// defaults, keys, indexes and foreign keys; only the column types differ.
describe("the PostgreSQL mirror (schema.pg.ts)", () => {
	it("has exactly the tables of schema.ts", () => {
		expect([...pgTables.keys()].sort()).toEqual(
			[...sqliteTables.keys()].sort(),
		);
	});

	for (const [name, sqliteConfig] of sqliteTables) {
		it(`mirrors ${name}`, () => {
			const pgConfig = pgTables.get(name);
			expect(pgConfig, `${name} is missing in schema.pg.ts`).toBeDefined();
			if (!pgConfig) return;
			expect(shapeOf(pgConfig, pgType)).toEqual(
				shapeOf(sqliteConfig, sqliteType),
			);
		});
	}

	it('stores every text column with COLLATE "C" (rank keys and names order by bytes, as in SQLite)', () => {
		const loose = [...pgTables].flatMap(([table, config]) =>
			config.columns
				.filter((c) => c.getSQLType().startsWith("text"))
				.filter((c) => c.getSQLType() !== PG_TEXT)
				.map((c) => `${table}.${c.name}`),
		);
		expect(loose).toEqual([]);
		const tasks = pgTables.get("tasks");
		const rank = tasks?.columns.find((c) => c.name === "rank");
		expect(rank?.getSQLType()).toBe(PG_TEXT);
	});

	it("stores instants as bigint read as a JS number", () => {
		const users = pgTables.get("users");
		const createdAt = users?.columns.find((c) => c.name === "created_at");
		expect(createdAt?.columnType).toBe("PgBigInt53");
		expect(createdAt?.getSQLType()).toBe("bigint");
	});
});
