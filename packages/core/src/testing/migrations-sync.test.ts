import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableName, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { pgSchema } from "../db/dialect";
import { MIGRATIONS } from "../db/migrate";
import { migrations } from "../db/migrations.generated";
import { openPgliteTestDb } from "./harness";

const migrationsDir = (dialect: "sqlite" | "postgres") =>
	join(fileURLToPath(import.meta.url), "../../../migrations", dialect);

/** The migrations a drizzle-kit folder holds, in journal order. */
function onDisk(dialect: "sqlite" | "postgres") {
	const dir = migrationsDir(dialect);
	const journal = JSON.parse(
		readFileSync(join(dir, "meta", "_journal.json"), "utf8"),
	) as { entries: { tag: string }[] };
	return journal.entries.map((e) => ({
		tag: e.tag,
		sql: readFileSync(join(dir, `${e.tag}.sql`), "utf8"),
	}));
}

/** SQLite migrations 0000–0025 are folded into PostgreSQL's 0000. */
const SQLITE_TAGS_IN_PG_BASE = 26;

const nameOf = (tag: string) => tag.replace(/^\d+_/, "");

// Fails when a migrations folder and migrations.generated.ts drift apart:
// run `pnpm db:generate --name <tag>` (or `node scripts/embed-migrations.mjs`).
describe("embedded migrations", () => {
	it("the SQLite list matches migrations/sqlite (SQL files and journal)", () => {
		expect(MIGRATIONS.sqlite).toEqual(onDisk("sqlite"));
		expect(migrations).toBe(MIGRATIONS.sqlite);
	});

	it("the PostgreSQL list has the SQLite tags, in the same order", () => {
		expect(MIGRATIONS.postgres.map((m) => m.tag)).toEqual(
			MIGRATIONS.sqlite.map((m) => m.tag),
		);
	});

	it("the PostgreSQL list is migrations/postgres laid over the SQLite tags", () => {
		const pg = onDisk("postgres");
		const [base, ...later] = pg;
		expect(base?.tag).toBe("0000_init");
		const expected = MIGRATIONS.sqlite.map((m, i) => {
			if (i === 0) return { tag: m.tag, sql: base?.sql };
			if (i < SQLITE_TAGS_IN_PG_BASE) return { tag: m.tag, sql: "" };
			const own = later[i - SQLITE_TAGS_IN_PG_BASE];
			expect(own && nameOf(own.tag), `PostgreSQL twin of ${m.tag}`).toBe(
				nameOf(m.tag),
			);
			return { tag: m.tag, sql: own?.sql };
		});
		expect(MIGRATIONS.postgres).toEqual(expected);
		expect(later.length).toBe(
			MIGRATIONS.sqlite.length - SQLITE_TAGS_IN_PG_BASE,
		);
	});
});

/**
 * What PostgreSQL 14–17 cannot run (PGlite is 18, so running is no proof):
 * syntax added in 15+ and identifiers past the 63-byte limit.
 */
function beyondPg14(sqlText: string): string[] {
	const found: string[] = [];
	const rules: [string, RegExp][] = [
		["NULLS NOT DISTINCT (15+)", /\bNULLS\s+NOT\s+DISTINCT\b/i],
		["MERGE (15+)", /\bMERGE\s+INTO\b/i],
		["JSON_TABLE (17+)", /\bJSON_TABLE\b/i],
		["SQL/JSON function (16+)", /\bJSON_\w*\s*\(/i],
		["virtual generated column (18+)", /\bGENERATED\b[^,;]*\bVIRTUAL\b/i],
	];
	for (const [what, re] of rules) if (re.test(sqlText)) found.push(what);
	for (const [, name] of sqlText.matchAll(/"([^"]*)"/g))
		if (name && new TextEncoder().encode(name).length > 63)
			found.push(`identifier longer than 63 bytes: ${name}`);
	return found;
}

describe("PostgreSQL migrations stay within PostgreSQL 14–17", () => {
	it("the check catches what 14 cannot run", () => {
		expect(
			beyondPg14(
				[
					'CREATE UNIQUE INDEX "a" ON "t" ("x") NULLS NOT DISTINCT;',
					'MERGE INTO "t" USING "s" ON true WHEN MATCHED THEN DO NOTHING;',
					"SELECT * FROM JSON_TABLE('[]', '$[*]' COLUMNS (a int));",
					"SELECT json_value('{}', '$.a');",
					'ALTER TABLE "t" ADD COLUMN "y" int GENERATED ALWAYS AS (1) VIRTUAL;',
					`CREATE TABLE "${"x".repeat(64)}" ("json_payload" text);`,
				].join("\n"),
			),
		).toHaveLength(6);
		expect(beyondPg14('CREATE TABLE "t" ("json_payload" text);')).toEqual([]);
	});

	it("no file in migrations/postgres uses any of it", () => {
		const dir = migrationsDir("postgres");
		const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
		expect(files.length).toBeGreaterThan(0);
		const found = files.flatMap((f) =>
			beyondPg14(readFileSync(join(dir, f), "utf8")).map((w) => `${f}: ${w}`),
		);
		expect(found).toEqual([]);
	});
});

// The migrated database itself, read back from the catalog (not drizzle-kit's
// pushSchema, which never sees COLLATE "C" and always proposes to re-add it).

type Columns = Record<
	string,
	{
		type: string;
		collation: string | null;
		notNull: boolean;
		default: string | null;
	}
>;
type Shape = {
	columns: Columns;
	primaryKey: string[];
	uniques: { name: string; columns: string[] }[];
	indexes: { name: string; unique: boolean; columns: string[] }[];
	foreignKeys: {
		name: string;
		columns: string[];
		foreignTable: string;
		foreignColumns: string[];
		onDelete: string;
	}[];
};

const byName = <T extends { name: string }>(list: T[]) =>
	[...list].sort((a, b) => (a.name < b.name ? -1 : 1));

function expectedDefault(value: unknown): string | null {
	if (value === undefined) return null;
	if (typeof value === "string") return `'${value.replace(/'/g, "''")}'::text`;
	return String(value);
}

/** What schema.pg.ts says a table looks like, in catalog terms. */
function declared(table: PgTable): Shape {
	const config = getTableConfig(table);
	const name = config.name;
	const single = config.columns.filter((c) => c.primary).map((c) => c.name);
	return {
		columns: Object.fromEntries(
			config.columns.map((c) => {
				const sqlType = c.getSQLType();
				const collated = sqlType === 'text COLLATE "C"';
				return [
					c.name,
					{
						type: collated ? "text" : sqlType,
						collation: collated ? "C" : null,
						notNull: c.notNull,
						default: expectedDefault(c.default),
					},
				];
			}),
		),
		primaryKey:
			single.length > 0
				? single
				: (config.primaryKeys[0]?.columns.map((c) => c.name) ?? []),
		uniques: byName([
			...config.columns
				.filter((c) => c.isUnique)
				.map((c) => ({
					name: c.uniqueName ?? `${name}_${c.name}_unique`,
					columns: [c.name],
				})),
			...config.uniqueConstraints.map((u) => ({
				name: u.getName() ?? "",
				columns: u.columns.map((c) => c.name),
			})),
		]),
		indexes: byName(
			config.indexes.map((i) => ({
				name: i.config.name ?? "",
				unique: i.config.unique,
				columns: i.config.columns.map((c) =>
					c && "name" in c ? String(c.name) : "?",
				),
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

const ON_DELETE: Record<string, string> = {
	a: "no action",
	r: "restrict",
	c: "cascade",
	n: "set null",
	d: "set default",
};

type Row = Record<string, unknown>;

/** What the migrated database holds, table by table, from the catalog. */
async function introspect(
	db: Awaited<ReturnType<typeof openPgliteTestDb>>,
): Promise<Map<string, Shape>> {
	const rows = async (query: string) =>
		(await db.execute(sql.raw(query))).rows as Row[];
	const shapes = new Map<string, Shape>();
	const shape = (table: string) => {
		let s = shapes.get(table);
		if (!s) {
			s = {
				columns: {},
				primaryKey: [],
				uniques: [],
				indexes: [],
				foreignKeys: [],
			};
			shapes.set(table, s);
		}
		return s;
	};
	for (const r of await rows(
		`SELECT table_name, column_name, data_type, collation_name, is_nullable, column_default
		 FROM information_schema.columns WHERE table_schema = 'public'
		 ORDER BY table_name, ordinal_position`,
	))
		shape(String(r.table_name)).columns[String(r.column_name)] = {
			type: String(r.data_type),
			collation: (r.collation_name as string | null) ?? null,
			notNull: r.is_nullable === "NO",
			default: (r.column_default as string | null) ?? null,
		};
	const columnsOf = `ARRAY(SELECT a.attname::text FROM unnest(%KEYS%) WITH ORDINALITY k(n, o)
		JOIN pg_attribute a ON a.attrelid = %REL% AND a.attnum = k.n ORDER BY k.o)`;
	for (const r of await rows(
		`SELECT t.relname AS table_name, c.conname, c.contype, c.confdeltype,
		   f.relname AS foreign_table,
		   ${columnsOf.replace("%KEYS%", "c.conkey").replace("%REL%", "c.conrelid")} AS columns,
		   ${columnsOf.replace("%KEYS%", "c.confkey").replace("%REL%", "c.confrelid")} AS foreign_columns
		 FROM pg_constraint c
		 JOIN pg_class t ON t.oid = c.conrelid
		 JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
		 LEFT JOIN pg_class f ON f.oid = c.confrelid
		 WHERE c.contype IN ('p', 'u', 'f')`,
	)) {
		const s = shape(String(r.table_name));
		const columns = r.columns as string[];
		if (r.contype === "p") s.primaryKey = columns;
		else if (r.contype === "u")
			s.uniques.push({ name: String(r.conname), columns });
		else
			s.foreignKeys.push({
				name: String(r.conname),
				columns,
				foreignTable: String(r.foreign_table),
				foreignColumns: r.foreign_columns as string[],
				onDelete: ON_DELETE[String(r.confdeltype)] ?? String(r.confdeltype),
			});
	}
	// Indexes that are not behind a primary key or unique constraint.
	for (const r of await rows(
		`SELECT t.relname AS table_name, i.relname AS index_name, x.indisunique,
		   ${columnsOf.replace("%KEYS%", "x.indkey::int2[]").replace("%REL%", "x.indrelid")} AS columns
		 FROM pg_index x
		 JOIN pg_class i ON i.oid = x.indexrelid
		 JOIN pg_class t ON t.oid = x.indrelid
		 JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
		 WHERE NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)`,
	))
		shape(String(r.table_name)).indexes.push({
			name: String(r.index_name),
			unique: Boolean(r.indisunique),
			columns: r.columns as string[],
		});
	for (const s of shapes.values()) {
		s.uniques = byName(s.uniques);
		s.indexes = byName(s.indexes);
		s.foreignKeys = byName(s.foreignKeys);
	}
	return shapes;
}

describe("a PostgreSQL migrated with MIGRATIONS.postgres", () => {
	it("has exactly the tables, columns, keys, indexes and foreign keys of schema.pg.ts", async () => {
		const db = await openPgliteTestDb();
		const actual = await introspect(db);
		const control = actual.get("__ocicat_migrations");
		expect(control?.columns).toEqual({
			tag: { type: "text", collation: null, notNull: true, default: null },
			applied_at: {
				type: "bigint",
				collation: null,
				notNull: true,
				default: null,
			},
		});
		actual.delete("__ocicat_migrations");

		const tables = Object.values(pgSchema as Record<string, unknown>).filter(
			(t): t is PgTable => is(t, PgTable),
		);
		expect([...actual.keys()].sort()).toEqual(
			tables.map((t) => getTableName(t)).sort(),
		);
		for (const table of tables)
			expect(actual.get(getTableName(table)), getTableName(table)).toEqual(
				declared(table),
			);
	});
});
