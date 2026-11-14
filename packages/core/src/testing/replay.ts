import { sql } from "drizzle-orm";
import type { Db } from "../db/types";

/**
 * Copies whole tables from `from` to `to`, keeping only the columns `to`
 * already has. Lets a migration test seed an OLD schema with the current
 * fixtures (which write every current column): seed a fully migrated database,
 * then replay the rows into the older one. Pass tables in foreign-key order.
 */
export async function replayTables(
	from: Db,
	to: Db,
	tables: string[],
): Promise<void> {
	for (const table of tables) {
		const columns = (
			await to.all<{ name: string }>(sql.raw(`PRAGMA table_info(${table})`))
		).map((c) => c.name);
		const rows = await from.all<Record<string, unknown>>(
			sql.raw(`SELECT * FROM ${table}`),
		);
		for (const row of rows) {
			const names = columns.filter((c) => c in row);
			const values = names.map((c) => sql`${row[c]}`);
			await to.run(
				sql`INSERT INTO ${sql.raw(table)} (${sql.raw(names.join(", "))}) VALUES (${sql.join(values, sql`, `)})`,
			);
		}
	}
}
