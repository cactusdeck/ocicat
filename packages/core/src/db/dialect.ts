import { type Column, getTableName, is, type SQL, sql } from "drizzle-orm";
import { PgDatabase, PgTable, alias as pgAlias } from "drizzle-orm/pg-core";
import {
	type BuildAliasTable,
	type SQLiteTable,
	alias as sqliteAlias,
} from "drizzle-orm/sqlite-core";
import * as pgSchema from "./schema.pg";
import type { Db, DbOrTx } from "./types";

// The one place that knows there are two databases. Services build their SQL
// with the tables of schema.ts on both; what differs goes through here. No
// driver is imported: the PostgreSQL client is built by the server (and by the
// test harness) and handed over with `asDb`.

export type Dialect = "sqlite" | "postgres";

export { pgSchema };

/** Which database a handle (or one of its transactions) talks to. */
export function dialectOf(db: DbOrTx): Dialect {
	return is(db, PgDatabase) ? "postgres" : "sqlite";
}

/** The PostgreSQL side of a handle `dialectOf` named "postgres". */
type PgHandle = { execute(query: SQL): Promise<unknown> };

/** Runs a statement that returns nothing (DDL, control-table writes). */
export async function execRaw(db: DbOrTx, query: SQL): Promise<void> {
	if (dialectOf(db) === "sqlite") await db.run(query);
	else await (db as unknown as PgHandle).execute(query);
}

/** Runs a query and returns its rows as plain objects. */
export async function rowsRaw<T>(db: DbOrTx, query: SQL): Promise<T[]> {
	if (dialectOf(db) === "sqlite") return db.all<T>(query);
	const result = await (db as unknown as PgHandle).execute(query);
	// postgres-js hands back the rows themselves; PGlite, `{ rows }`.
	return (
		Array.isArray(result) ? result : (result as { rows: T[] }).rows
	) as T[];
}

/**
 * The "blocks" edges reachable from task `from` through live tasks (an edge
 * into a trashed task is left out, and not followed), each once, in
 * breadth-first order, at most `limit`. One recursive query, the same text on
 * both databases: walking a long chain level by level would be one round trip
 * per hop inside the writer's transaction. Both stop the walk once the outer
 * query has its `limit` rows; `UNION` keeps it finite on a loop.
 */
export async function blockEdgesFrom(
	db: DbOrTx,
	from: string,
	limit: number,
): Promise<{ from: string; to: string }[]> {
	return rowsRaw<{ from: string; to: string }>(
		db,
		sql`WITH RECURSIVE reach(from_id, to_id) AS (
			SELECT r.from_task_id, r.to_task_id
			FROM task_relations r JOIN tasks t ON t.id = r.to_task_id
			WHERE r.from_task_id = ${from} AND r.type = ${"blocks"} AND t.deleted_at IS NULL
			UNION
			SELECT r.from_task_id, r.to_task_id
			FROM reach
			JOIN task_relations r ON r.from_task_id = reach.to_id
			JOIN tasks t ON t.id = r.to_task_id
			WHERE r.type = ${"blocks"} AND t.deleted_at IS NULL
		)
		SELECT from_id AS "from", to_id AS "to" FROM reach LIMIT ${limit}`,
	);
}

// Sets of values travel as ONE JSON parameter: the SQL text is the same for
// any length, so a statement is prepared once per call site (`preparingShort`)
// instead of once per length, and no list ever hits a parameter limit.

/** A name `jsonRows` and `jsonText` write into the SQL text: plain lower-case. */
const SQL_NAME = /^[a-z][a-z0-9_]*$/;

function sqlName(name: string, what: string): string {
	if (!SQL_NAME.test(name)) throw new Error(`not a ${what}: ${name}`);
	return name;
}

/**
 * `column IN (the strings of values)`, with `values` as one JSON parameter:
 * SQLite `IN (SELECT value FROM json_each(?))`, PostgreSQL
 * `IN (SELECT jsonb_array_elements_text($1::jsonb))`. An empty list matches
 * nothing. Text columns only (ids): PostgreSQL compares the elements as
 * text, so an integer column fails there (`integer = text`).
 */
export function inJsonList(
	db: DbOrTx,
	column: Column,
	values: readonly string[],
): SQL {
	return sql`${column} IN ${jsonList(db, values)}`;
}

/** A half of a UTF-16 pair without its other half (a string cut in two). */
const LONE_SURROGATE =
	/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * The one JSON parameter of a set, with every lone surrogate as U+FFFD: what
 * the drivers already store for a text parameter, and what PostgreSQL's json
 * requires (it refuses the escape `\ud83e` alone).
 */
function jsonParam(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		typeof v === "string" ? v.replace(LONE_SURROGATE, "\uFFFD") : v,
	);
}

/** `(SELECT <each string of values>)`, one JSON parameter. */
function jsonList(db: DbOrTx, values: readonly string[]): SQL {
	const json = jsonParam(values);
	return dialectOf(db) === "sqlite"
		? sql`(SELECT value FROM json_each(${json}))`
		: sql`(SELECT jsonb_array_elements_text(${json}::jsonb))`;
}

/** A column of `jsonRows`: `int` holds instants too (bigint in PostgreSQL). */
export type JsonRowsColumn = { name: string; type: "text" | "int" | "real" };

const PG_TYPE = { text: "text", int: "bigint", real: "double precision" };

/**
 * `rows` as a table to select, join or `UPDATE … FROM`, named `alias`, with
 * one JSON parameter: SQLite `(SELECT json_extract(value, '$.c') AS "c", …
 * FROM json_each(?)) AS "alias"`, PostgreSQL `jsonb_to_recordset($1::jsonb)
 * AS "alias"("c" text, …)`. A key a row lacks reads as NULL. Names (alias and
 * columns) are plain lower-case identifiers, written as they are: refer to
 * them as `alias.c`. `int` is a PostgreSQL bigint (an instant in ms does not
 * fit in an int4) and `real` a double precision; SQLite keeps the JSON
 * number.
 */
export function jsonRows(
	db: DbOrTx,
	alias: string,
	cols: readonly JsonRowsColumn[],
	rows: readonly Record<string, string | number | null>[],
): SQL {
	const name = sqlName(alias, "table alias");
	if (cols.length === 0) throw new Error("jsonRows needs a column");
	const names = cols.map((c) => sqlName(c.name, "column name"));
	const json = jsonParam(rows);
	if (dialectOf(db) === "sqlite") {
		const select = names
			.map((c) => `json_extract(value, '$.${c}') AS "${c}"`)
			.join(", ");
		return sql`(SELECT ${sql.raw(select)} FROM json_each(${json})) AS ${sql.raw(`"${name}"`)}`;
	}
	const defs = cols
		.map((c, i) => `"${names[i]}" ${PG_TYPE[c.type]}`)
		.join(", ");
	return sql`jsonb_to_recordset(${json}::jsonb) AS ${sql.raw(`"${name}"(${defs})`)}`;
}

/**
 * The value of `key` in a JSON text column, as SQL: SQLite `json_extract(col,
 * '$.key')`, PostgreSQL `(col::jsonb ->> 'key')`. Only for keys that hold
 * strings (ids): PostgreSQL gives every value as text, while SQLite gives a
 * JSON number as a number (the type says string). NULL when the key is
 * missing; a row whose text is not JSON makes the query fail, and so does,
 * on PostgreSQL, one with a lone surrogate (`\ud83e`), which `JSON.stringify`
 * writes and its json refuses: not for history `data` (the undo reads that
 * in JS).
 */
export function jsonText(
	db: DbOrTx,
	column: Column,
	key: string,
): SQL<string | null> {
	if (!/^[A-Za-z]+$/.test(key)) throw new Error(`not a JSON key: ${key}`);
	return dialectOf(db) === "sqlite"
		? sql<string | null>`json_extract(${column}, ${sql.raw(`'$.${key}'`)})`
		: sql<string | null>`(${column}::jsonb ->> ${sql.raw(`'${key}'`)})`;
}

/**
 * The tasks `ids` and every ancestor of theirs (following `parent_id`), each
 * once, trashed ones included: what checking a new parent needs, in one
 * recursive query with the same text for any number of ids. `UNION` keeps a
 * loop finite. Unknown ids are left out.
 */
export async function ancestorsOf(
	db: DbOrTx,
	ids: readonly string[],
): Promise<
	{
		id: string;
		parentId: string | null;
		projectId: string;
		deletedAt: number | null;
	}[]
> {
	const rows = await rowsRaw<{
		id: string;
		parentId: string | null;
		projectId: string;
		deletedAt: number | string | null;
	}>(
		db,
		sql`WITH RECURSIVE up(id, parent_id, project_id, deleted_at) AS (
			SELECT t.id, t.parent_id, t.project_id, t.deleted_at FROM tasks t WHERE t.id IN ${jsonList(db, ids)}
			UNION
			SELECT t.id, t.parent_id, t.project_id, t.deleted_at
			FROM up JOIN tasks t ON t.id = up.parent_id
		)
		SELECT id, parent_id AS "parentId", project_id AS "projectId", deleted_at AS "deletedAt" FROM up`,
	);
	return rows.map((r) => ({
		id: r.id,
		parentId: r.parentId,
		projectId: r.projectId,
		deletedAt: r.deletedAt === null ? null : Number(r.deletedAt),
	}));
}

/**
 * Hands a drizzle PostgreSQL database to the services with the type they use.
 * A plain cast, never a wrapper: `runTx` queues writers by the identity of
 * `ctx.db`.
 */
export function asDb(pgDb: unknown): Db {
	return pgDb as Db;
}

/**
 * The `types` option of a postgres-js client the services can use (the
 * server's pool and the test harness): int8 instants come back as numbers, as
 * with SQLite, not strings; booleans are written the way the services write
 * them (1/0, drizzle's integer boolean), which postgres-js alone would store
 * as false. Plain data: no driver is imported here.
 */
export const PG_CLIENT_TYPES = {
	bigint: { to: 20, from: [20], parse: Number, serialize: String },
	bool: {
		to: 16,
		from: [16],
		parse: (x: string) => x === "t",
		serialize: (x: unknown) => (x === true || x === 1 ? "t" : "f"),
	},
};

/**
 * Which statements `preparingShort` keeps prepared: at most this many
 * parameters and this much SQL.
 */
export const PG_PREPARE_MAX = { params: 50, sqlLength: 4096 };

/**
 * A list of values whose length is the caller's: `in ($1, …)` / `not in (…)`
 * (drizzle's `inArray`) and the rows of a multi-row insert, `($1, $2), ($3, …`.
 * Every length is another text, so preparing them would leave a statement per
 * length and call site on each connection; without them, the prepared set is
 * bounded by the call sites.
 */
const VALUE_LIST = /\bin \(\$\d|\), \(\$\d/i;

/**
 * Whether `preparingShort` prepares a statement: it has parameters, at most
 * `PG_PREPARE_MAX` of them and of SQL, and no list of values whose length is
 * the caller's (`VALUE_LIST`).
 */
export const isPreparable = (query: string, params?: unknown[]): boolean =>
	params !== undefined &&
	params.length > 0 &&
	params.length <= PG_PREPARE_MAX.params &&
	query.length <= PG_PREPARE_MAX.sqlLength &&
	!VALUE_LIST.test(query);

type Callback = (sql: object) => unknown;

/**
 * A postgres-js client (the server's pool, the test harness's) whose short
 * statements with parameters are prepared once per connection. drizzle sends
 * every statement unnamed, and postgres-js then needs two round trips for one
 * with parameters (Parse+Describe, wait for the types, then Bind+Execute),
 * re-planned each time; prepared, a repeated statement is one round trip. A
 * statement without parameters already goes in one, so it is left alone, as
 * is everything else the client does. Lists of values are never prepared
 * (VALUE_LIST). Needs a session (not a transaction-mode pooler): prepared
 * statements live on the connection; `?prepare=false` in the URL turns them
 * off in postgres-js itself. Plain JS: no driver.
 */
export function preparingShort<T extends object>(client: T): T {
	return new Proxy(client, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target);
			if (typeof value !== "function") return value;
			const fn = value as (...args: unknown[]) => unknown;
			if (prop === "unsafe")
				return (query: string, params?: unknown[], options?: object) =>
					fn.call(
						target,
						query,
						params,
						isPreparable(query, params)
							? { ...options, prepare: true }
							: options,
					);
			if (prop === "begin" || prop === "savepoint")
				return (...args: unknown[]) => {
					// begin(options?, callback) and savepoint(name?, callback).
					const at = args.findIndex((a) => typeof a === "function");
					if (at >= 0) {
						const callback = args[at] as Callback;
						args[at] = (sql: object) => callback(preparingShort(sql));
					}
					return fn.apply(target, args);
				};
			return fn.bind(target);
		},
	});
}

const pgTables = new Map<string, PgTable>(
	Object.values(pgSchema as Record<string, unknown>)
		.filter((t): t is PgTable => is(t, PgTable))
		.map((t) => [getTableName(t), t]),
);

/**
 * `alias(table, name)` for the database `db` talks to. PostgreSQL only renders
 * a join on an alias of one of its own tables (`"tasks" "other_task"`), so
 * there the alias is taken from the mirror table of the same name; its columns
 * have the same names, so the query reads the same.
 */
export function aliasOf<T extends SQLiteTable, A extends string>(
	db: DbOrTx,
	table: T,
	name: A,
): BuildAliasTable<T, A> {
	if (dialectOf(db) === "sqlite") return sqliteAlias(table, name);
	const tableName: string = getTableName(table);
	const mirror = pgTables.get(tableName);
	if (!mirror) throw new Error(`schema.pg.ts has no table ${tableName}`);
	return pgAlias(mirror, name) as unknown as BuildAliasTable<T, A>;
}
