import { type Db, migrate, schema } from "@cactusdeck/pulso-core";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { is, sql } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { RemotePreparedQuery } from "drizzle-orm/sqlite-proxy/session";

// The demo's database: core's SQLite schema and migrations over SQLite compiled
// to WebAssembly, held in memory. The whole file goes in and out as bytes
// (`openDemoDb(seed)`, `exportBytes()`); persist.ts keeps them.

export type DemoDb = {
	/** The handle core's `Ctx.db` expects (drizzle over the WASM database). */
	drizzle: Db;
	/** The whole database file as it is now. */
	exportBytes(): Uint8Array;
	/** Rows written since it was opened: unchanged means there is nothing new to save. */
	changes(): number;
	close(): void;
};

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
type Oo1Db = InstanceType<Sqlite3["oo1"]["DB"]>;
type Row = unknown[];

/** Where the browser build finds the `.wasm` file (the worker sets it before the first open). */
let wasmUrl: string | undefined;
export function setWasmUrl(url: string): void {
	wasmUrl = url;
}

/** Emscripten's options; the package's types leave them out. */
const init = sqlite3InitModule as (options?: {
	locateFile?: (file: string) => string;
}) => Promise<Sqlite3>;

let loading: Promise<Sqlite3> | null = null;
function loadSqlite(): Promise<Sqlite3> {
	loading ??= init(
		wasmUrl ? { locateFile: () => wasmUrl as string } : undefined,
	);
	return loading;
}

/**
 * Bytes 18 and 19 of the header say whether the file uses a write-ahead log
 * (2) or a rollback journal (1). A database held in memory cannot keep a WAL,
 * so a file written in WAL mode is read as a rollback-journal one; the content
 * is the same once the log has been checkpointed into the file.
 */
function withoutWal(bytes: Uint8Array): Uint8Array {
	if (bytes.length < 20 || (bytes[18] !== 2 && bytes[19] !== 2)) return bytes;
	const copy = bytes.slice();
	copy[18] = 1;
	copy[19] = 1;
	return copy;
}

function deserialize(sqlite3: Sqlite3, db: Oo1Db, bytes: Uint8Array): void {
	const { capi, wasm } = sqlite3;
	const pointer = wasm.allocFromTypedArray(bytes);
	const rc = capi.sqlite3_deserialize(
		db,
		"main",
		pointer,
		bytes.byteLength,
		bytes.byteLength,
		capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
	);
	db.checkRc(rc);
}

/** Runs one statement and returns its rows as arrays, in column order. */
function query(db: Oo1Db, sql: string, params: unknown[]): Row[] {
	return db.exec({
		sql,
		bind: params.length > 0 ? (params as never) : undefined,
		rowMode: "array",
		returnValue: "resultRows",
	}) as Row[];
}

/** Runs one statement and returns its rows as objects keyed by column name. */
function queryObjects(
	db: Oo1Db,
	sql: string,
	params: unknown[],
): Record<string, unknown>[] {
	return db.exec({
		sql,
		bind: params.length > 0 ? (params as never) : undefined,
		rowMode: "object",
		returnValue: "resultRows",
	}) as Record<string, unknown>[];
}

/** SQLite has no boolean and the WASM binding no `bigint` columns by default: what goes in. */
function bindable(params: unknown[]): unknown[] {
	return params.map((p) =>
		typeof p === "boolean" ? (p ? 1 : 0) : p instanceof Date ? p.getTime() : p,
	);
}

type Method = "run" | "all" | "values" | "get";
/** drizzle's proxy reads `rows`: the rows, or for `get` the first row (typed as a list). */
type ProxyResult = { rows: unknown[] };

/**
 * Opens `seed` (a whole SQLite file; empty = a new database) in memory and
 * applies the migrations this code knows that it lacks.
 */
export async function openDemoDb(seed: Uint8Array): Promise<DemoDb> {
	const sqlite3 = await loadSqlite();
	const raw = new sqlite3.oo1.DB(":memory:", "c");
	if (seed.byteLength > 0)
		try {
			deserialize(sqlite3, raw, withoutWal(seed));
		} catch (err) {
			raw.close();
			throw err;
		}
	raw.exec("PRAGMA foreign_keys = ON");

	// drizzle's proxy hands every statement to one callback and maps typed
	// results by position; plain `db.all(sql)` / `db.get(sql)` (core's raw
	// reads) return what the callback gives unchanged and expect objects. The
	// callback alone cannot tell them apart, so each prepared query gets the
	// callback that answers in the shape it reads (see `prepareQuery` below).
	const answer =
		(objects: boolean) =>
		async (
			sql: string,
			params: unknown[],
			method: Method,
		): Promise<ProxyResult> => {
			const bound = bindable(params);
			if (method === "run") {
				query(raw, sql, bound);
				return { rows: [] };
			}
			const rows =
				objects && method !== "values"
					? queryObjects(raw, sql, bound)
					: query(raw, sql, bound);
			return { rows: (method === "get" ? rows[0] : rows) as unknown[] };
		};
	const asArrays = answer(false);
	const asObjects = answer(true);

	const db = drizzle(asArrays, { schema }) as unknown as Db;
	const session = (db as unknown as { session: SessionLike }).session;
	session.prepareQuery = (
		query,
		fields,
		executeMethod,
		isResponseInArrayMode,
		customResultMapper,
		queryMetadata,
		cacheConfig,
	) =>
		new RemotePreparedQuery(
			fields || customResultMapper || isResponseInArrayMode
				? asArrays
				: asObjects,
			query,
			session.logger,
			session.cache,
			queryMetadata,
			cacheConfig,
			fields,
			executeMethod,
			isResponseInArrayMode,
			customResultMapper,
		);

	try {
		await migrate(db);
	} catch (err) {
		// Bytes that are no database, or one this code cannot migrate.
		raw.close();
		throw err;
	}

	return {
		drizzle: db,
		exportBytes: () => sqlite3.capi.sqlite3_js_db_export(raw),
		changes: () => Number(raw.changes(true)),
		close: () => raw.close(),
	};
}

/** The part of drizzle's proxy session that `openDemoDb` replaces (not exported by drizzle). */
type SessionLike = {
	logger: ConstructorParameters<typeof RemotePreparedQuery>[2];
	cache: ConstructorParameters<typeof RemotePreparedQuery>[3];
	prepareQuery: (
		query: ConstructorParameters<typeof RemotePreparedQuery>[1],
		fields: ConstructorParameters<typeof RemotePreparedQuery>[6],
		executeMethod: ConstructorParameters<typeof RemotePreparedQuery>[7],
		isResponseInArrayMode: boolean,
		customResultMapper: ConstructorParameters<typeof RemotePreparedQuery>[9],
		queryMetadata: ConstructorParameters<typeof RemotePreparedQuery>[4],
		cacheConfig: ConstructorParameters<typeof RemotePreparedQuery>[5],
	) => RemotePreparedQuery;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The columns that hold a point in time: integers in milliseconds (`*_at`,
 * `send_after`) and calendar days as `YYYY-MM-DD` text (`*_date`, `*_on`,
 * `date_value`), taken from core's schema.
 */
function datedColumns(): {
	table: string;
	instants: string[];
	days: string[];
}[] {
	const out: { table: string; instants: string[]; days: string[] }[] = [];
	for (const value of Object.values(schema)) {
		if (!is(value, SQLiteTable)) continue;
		const config = getTableConfig(value);
		const instants: string[] = [];
		const days: string[] = [];
		for (const column of config.columns) {
			const type = column.getSQLType();
			if (type === "integer" && /(_at|^send_after)$/.test(column.name))
				instants.push(column.name);
			else if (type === "text" && /(_date|_on|^date_value)$/.test(column.name))
				days.push(column.name);
		}
		if (instants.length > 0 || days.length > 0)
			out.push({ table: config.name, instants, days });
	}
	return out;
}

/**
 * Moves every date of the database `days` whole days forward, so a seed made
 * on one day reads the same on any later one: today's cycle is still today's,
 * what was due tomorrow still is. One transaction.
 */
export async function shiftDates(db: Db, days: number): Promise<void> {
	if (days === 0) return;
	const ms = days * DAY_MS;
	const modifier = `${days >= 0 ? "+" : ""}${days} days`;
	await db.transaction(async (tx) => {
		for (const { table, instants, days: dayColumns } of datedColumns()) {
			for (const column of instants)
				await tx.run(
					sql`UPDATE ${sql.identifier(table)} SET ${sql.identifier(column)} = ${sql.identifier(column)} + ${ms} WHERE ${sql.identifier(column)} IS NOT NULL`,
				);
			for (const column of dayColumns)
				await tx.run(
					sql`UPDATE ${sql.identifier(table)} SET ${sql.identifier(column)} = date(${sql.identifier(column)}, ${modifier}) WHERE ${sql.identifier(column)} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
				);
		}
	});
}

/** Whole days from `from` to `to` (rounded down): how far `shiftDates` moves a seed. */
export const daysBetween = (from: number, to: number): number =>
	Math.floor((to - from) / DAY_MS);
