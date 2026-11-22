import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Migration } from "../db/migrate";

/**
 * An extension's migrations exactly as drizzle-kit 0.31.11 generated them
 * (`generate` over a two-table schema `ext_demo_items` / `ext_demo_links`
 * edited between runs), never edited by hand:
 * - `sqlite-child`: the child table is rebuilt (a column's type changes);
 * - `sqlite-parent`: the parent of a cascading foreign key is rebuilt;
 * - `postgres`: creation, a set of changes, a dropped table.
 */
export function drizzleKitMigrations(
	set: "sqlite-child" | "sqlite-parent" | "postgres",
): Migration[] {
	const dir = fileURLToPath(
		new URL(`./fixtures/drizzle-kit/${set}/`, import.meta.url),
	);
	return readdirSync(dir)
		.filter((file) => file.endsWith(".sql"))
		.sort()
		.map((file) => ({
			tag: file.slice(0, -".sql".length),
			sql: readFileSync(`${dir}${file}`, "utf8"),
		}));
}
