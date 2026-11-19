import { PulsoError } from "@cactusdeck/pulso-shared";
import { type SQL, sql } from "drizzle-orm";
import { type Dialect, dialectOf, execRaw, rowsRaw } from "./dialect";
import { MIGRATIONS as GENERATED } from "./migrations.generated";
import type { Db } from "./types";

export type Migration = { tag: string; sql: string };

/**
 * Every migration this code knows, per dialect, oldest first. Both lists have
 * the same tags in the same order (see scripts/embed-migrations.mjs).
 */
export const MIGRATIONS: Record<Dialect, readonly Migration[]> = GENERATED;

const BREAKPOINT = "--> statement-breakpoint";

// The control table: `applied_at` holds Date.now(), past PostgreSQL's 32-bit integer.
const CONTROL_TABLE: Record<Dialect, SQL> = {
	sqlite: sql`CREATE TABLE IF NOT EXISTS __pulso_migrations (tag text PRIMARY KEY NOT NULL, applied_at integer NOT NULL)`,
	postgres: sql`CREATE TABLE IF NOT EXISTS __pulso_migrations (tag text PRIMARY KEY NOT NULL, applied_at bigint NOT NULL)`,
};

async function appliedTags(db: Db): Promise<string[]> {
	await execRaw(db, CONTROL_TABLE[dialectOf(db)]);
	const rows = await rowsRaw<{ tag: string }>(
		db,
		sql`SELECT tag FROM __pulso_migrations`,
	);
	return rows.map((r) => r.tag);
}

function assertKnown(applied: string[], list: readonly Migration[]): void {
	const known = new Set(list.map((m) => m.tag));
	const unknown = applied.filter((tag) => !known.has(tag));
	if (unknown.length > 0) {
		throw new PulsoError(
			"conflict",
			"La base de datos es de una versión más nueva de Pulso que este código. Actualiza Pulso antes de usarla.",
			{ unknown },
		);
	}
}

/** Tags of the migrations this code knows that the database has not applied yet. */
export async function pendingMigrations(
	db: Db,
	list: readonly Migration[] = MIGRATIONS[dialectOf(db)],
): Promise<string[]> {
	const applied = await appliedTags(db);
	assertKnown(applied, list);
	return list.map((m) => m.tag).filter((tag) => !applied.includes(tag));
}

/**
 * Applies pending migrations, each one atomically (DDL included: both SQLite
 * and PostgreSQL run it inside the transaction). Safe to call repeatedly. The
 * list is the one of the database's dialect; `options.migrations` replaces it
 * (tests, tooling).
 */
export async function migrate(
	db: Db,
	options: { migrations?: readonly Migration[] } = {},
): Promise<{ applied: string[] }> {
	const list = options.migrations ?? MIGRATIONS[dialectOf(db)];
	const pending = new Set(await pendingMigrations(db, list));
	const applied: string[] = [];
	for (const migration of list) {
		if (!pending.has(migration.tag)) continue;
		await db.transaction(async (tx) => {
			for (const statement of migration.sql.split(BREAKPOINT)) {
				if (statement.trim() === "") continue;
				await execRaw(tx, sql.raw(statement));
			}
			await execRaw(
				tx,
				sql`INSERT INTO __pulso_migrations (tag, applied_at) VALUES (${migration.tag}, ${Date.now()})`,
			);
		});
		applied.push(migration.tag);
	}
	return { applied };
}

/**
 * Tags of every migration this code knows, oldest first (backups check theirs
 * against it). The same in both dialects.
 */
export function knownMigrationTags(): string[] {
	return MIGRATIONS.sqlite.map((m) => m.tag);
}
