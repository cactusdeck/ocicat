import { EXTENSION_ID, PulsoError } from "@cactusdeck/pulso-shared";
import { type SQL, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { type Dialect, dialectOf, execRaw, rowsRaw } from "./dialect";
import { MIGRATIONS as GENERATED } from "./migrations.generated";
import { runTx } from "./tx";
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

// ── An extension's own migrations ───────────────────────────────────────────

// Apart from Community's: `migrate` never reads it, so Pulso boots the same
// with or without an extension's rows and tables.
const EXT_CONTROL_TABLE: Record<Dialect, SQL> = {
	sqlite: sql`CREATE TABLE IF NOT EXISTS __pulso_ext_migrations (ext text NOT NULL, tag text NOT NULL, applied_at integer NOT NULL, PRIMARY KEY (ext, tag))`,
	postgres: sql`CREATE TABLE IF NOT EXISTS __pulso_ext_migrations (ext text NOT NULL, tag text NOT NULL, applied_at bigint NOT NULL, PRIMARY KEY (ext, tag))`,
};

// The tables (and indexes) a statement creates, alters, renames, drops or
// inserts into: a plain reading of the SQL, not a parser and not a sandbox
// (the module is signed and trusted). What it references is not looked at.
const NAMED_TABLES = [
	/\bcreate\s+(?:temp(?:orary)?\s+)?table\s+(?:if\s+not\s+exists\s+)?([^\s(]+)/gi,
	/\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([^\s(]+)/gi,
	/\brename\s+to\s+([^\s(;]+)/gi,
	/\bdrop\s+(?:table|index)\s+(?:if\s+exists\s+)?([^\s(,;]+)/gi,
	/\bcreate\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?([^\s(]+)\s+on\s+(?:only\s+)?([^\s(]+)/gi,
	/\binsert\s+into\s+([^\s(]+)/gi,
];

const unquote = (name: string) => name.replace(/^[`"[]|[`"\]]$/g, "");

/** Names in `statement` that are not the extension's own (`prefix…`, unqualified). */
function foreignNames(statement: string, prefix: string): string[] {
	const out: string[] = [];
	for (const pattern of NAMED_TABLES)
		for (const match of statement.matchAll(pattern))
			for (const raw of match.slice(1)) {
				if (raw === undefined) continue;
				const name = unquote(raw).toLowerCase();
				if (!name.startsWith(prefix) || /[."`]/.test(name)) out.push(raw);
			}
	return out;
}

/**
 * Applies an extension's pending migrations, oldest first, each one in its
 * own `runTx` (atomic, DDL included), and records them in
 * `__pulso_ext_migrations` under `extId`. The tables and indexes they create,
 * alter, rename, drop or insert into must be the extension's own,
 * `ext_<id with _>_*`, so a future table of Community never collides
 * (`validation` otherwise, before anything runs; see `NAMED_TABLES`). A
 * tag of the extension that `list` does not know means data of a newer
 * version of it: `conflict`, nothing applied. `beforeApplying` runs once,
 * before the first migration, only when there is something to apply (the
 * server's copy of the SQLite file). Safe to call repeatedly.
 */
export async function migrateExtension(
	ctx: Ctx,
	extId: string,
	list: readonly Migration[],
	options: { beforeApplying?: () => Promise<void> } = {},
): Promise<{ applied: string[] }> {
	if (!EXTENSION_ID.test(extId))
		throw new PulsoError("validation", `Id de extensión no válido: ${extId}.`);
	const prefix = `ext_${extId.replaceAll("-", "_")}_`;
	for (const migration of list) {
		const names = foreignNames(migration.sql, prefix);
		if (names.length > 0)
			throw new PulsoError(
				"validation",
				`La migración ${migration.tag} del módulo ${extId} nombra tablas que no son suyas (${names.join(", ")}); solo puede usar ${prefix}*.`,
				{ tag: migration.tag, tables: names },
			);
	}
	const appliedOf = async (tx: Db) =>
		(
			await rowsRaw<{ tag: string }>(
				tx,
				sql`SELECT tag FROM __pulso_ext_migrations WHERE ext = ${extId}`,
			)
		).map((r) => r.tag);
	// Read with the tx (PGlite answers no read through ctx.db while one is open).
	const pending = await runTx(ctx, async (tx) => {
		await execRaw(tx, EXT_CONTROL_TABLE[dialectOf(tx)]);
		const applied = await appliedOf(tx);
		const known = new Set(list.map((m) => m.tag));
		const unknown = applied.filter((tag) => !known.has(tag));
		if (unknown.length > 0)
			throw new PulsoError(
				"conflict",
				`La base de datos tiene datos de una versión más nueva del módulo ${extId}. Actualiza el módulo antes de activarlo.`,
				{ unknown },
			);
		return list.filter((m) => !applied.includes(m.tag));
	});
	if (pending.length === 0) return { applied: [] };
	await options.beforeApplying?.();
	const done: string[] = [];
	for (const migration of pending) {
		const ran = await runTx(ctx, async (tx) => {
			if ((await appliedOf(tx)).includes(migration.tag)) return false;
			for (const statement of migration.sql.split(BREAKPOINT)) {
				if (statement.trim() === "") continue;
				await execRaw(tx, sql.raw(statement));
			}
			await execRaw(
				tx,
				sql`INSERT INTO __pulso_ext_migrations (ext, tag, applied_at) VALUES (${extId}, ${migration.tag}, ${ctx.now()})`,
			);
			return true;
		});
		if (ran) done.push(migration.tag);
	}
	return { applied: done };
}
