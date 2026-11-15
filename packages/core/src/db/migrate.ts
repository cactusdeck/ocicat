import { PulsoError } from "@cactusdeck/pulso-shared";
import { sql } from "drizzle-orm";
import { migrations } from "./migrations.generated";
import type { Db } from "./types";

export type Migration = { tag: string; sql: string };

const BREAKPOINT = "--> statement-breakpoint";

async function appliedTags(db: Db): Promise<string[]> {
	await db.run(
		sql`CREATE TABLE IF NOT EXISTS __pulso_migrations (tag text PRIMARY KEY NOT NULL, applied_at integer NOT NULL)`,
	);
	const rows = await db.all<{ tag: string }>(
		sql`SELECT tag FROM __pulso_migrations`,
	);
	return rows.map((r) => r.tag);
}

function assertKnown(applied: string[], list: Migration[]): void {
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
	list: Migration[] = migrations,
): Promise<string[]> {
	const applied = await appliedTags(db);
	assertKnown(applied, list);
	return list.map((m) => m.tag).filter((tag) => !applied.includes(tag));
}

/**
 * Applies pending migrations, each one atomically. Safe to call repeatedly.
 * `options.migrations` replaces the embedded list (tests, tooling).
 */
export async function migrate(
	db: Db,
	options: { migrations?: Migration[] } = {},
): Promise<{ applied: string[] }> {
	const list = options.migrations ?? migrations;
	const pending = new Set(await pendingMigrations(db, list));
	const applied: string[] = [];
	for (const migration of list) {
		if (!pending.has(migration.tag)) continue;
		await db.transaction(async (tx) => {
			for (const statement of migration.sql.split(BREAKPOINT)) {
				if (statement.trim() === "") continue;
				await tx.run(sql.raw(statement));
			}
			await tx.run(
				sql`INSERT INTO __pulso_migrations (tag, applied_at) VALUES (${migration.tag}, ${Date.now()})`,
			);
		});
		applied.push(migration.tag);
	}
	return { applied };
}

/** Tags of every migration this code knows, oldest first (backups check theirs against it). */
export function knownMigrationTags(): string[] {
	return migrations.map((m) => m.tag);
}
