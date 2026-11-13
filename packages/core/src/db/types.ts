import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type * as schema from "./schema";

export type Schema = typeof schema;

/** Async SQLite database; a `drizzle-orm/libsql` database satisfies it. */
export type Db = BaseSQLiteDatabase<"async", unknown, Schema>;

/** Handle passed to `db.transaction(async (tx) => …)`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Services accept either, so they can run inside or outside a transaction. */
export type DbOrTx = Db | Tx;
