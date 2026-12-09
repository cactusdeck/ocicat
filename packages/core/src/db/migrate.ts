import { EXTENSION_ID, OcicatError } from "@ocicat/shared";
import { type SQL, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { type Dialect, dialectOf, execRaw, rowsRaw } from "./dialect";
import {
	type ExtensionMigration,
	RefusedSql,
	readExtensionMigration,
} from "./extensionSql";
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
	sqlite: sql`CREATE TABLE IF NOT EXISTS __ocicat_migrations (tag text PRIMARY KEY NOT NULL, applied_at integer NOT NULL)`,
	postgres: sql`CREATE TABLE IF NOT EXISTS __ocicat_migrations (tag text PRIMARY KEY NOT NULL, applied_at bigint NOT NULL)`,
};

async function appliedTags(db: Db): Promise<string[]> {
	await execRaw(db, CONTROL_TABLE[dialectOf(db)]);
	const rows = await rowsRaw<{ tag: string }>(
		db,
		sql`SELECT tag FROM __ocicat_migrations`,
	);
	return rows.map((r) => r.tag);
}

function assertKnown(applied: string[], list: readonly Migration[]): void {
	const known = new Set(list.map((m) => m.tag));
	const unknown = applied.filter((tag) => !known.has(tag));
	if (unknown.length > 0) {
		throw new OcicatError(
			"conflict",
			{
				es: "La base de datos es de una versión más nueva de Ocicat que este código. Actualiza Ocicat antes de usarla.",
				en: "The database is from a newer version of Ocicat than this code. Update Ocicat before using it.",
			},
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

/** The table a `DROP TABLE` statement drops, lowercased; `null` for any other statement. */
function droppedTable(statement: string): string | null {
	const bare = statement.replace(/^\s*(?:--[^\n]*\n\s*)*/, "");
	const m =
		/^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?[`"[]?([A-Za-z0-9_]+)[`"\]]?\s*;?\s*$/i.exec(
			bare,
		);
	return m?.[1] ? m[1].toLowerCase() : null;
}

/**
 * Applies pending migrations, each one atomically (DDL included: both SQLite
 * and PostgreSQL run it inside the transaction). Safe to call repeatedly. The
 * list is the one of the database's dialect; `options.migrations` replaces it
 * (tests, tooling).
 *
 * On SQLite foreign keys cannot be off inside a transaction (the
 * `PRAGMA foreign_keys=OFF` of a drizzle-kit rebuild does nothing there): a
 * migration that drops a table whose rows another table's foreign key would
 * delete or change fails (`conflict`) and is rolled back, before any row goes.
 */
export async function migrate(
	db: Db,
	options: { migrations?: readonly Migration[] } = {},
): Promise<{ applied: string[] }> {
	const dialect = dialectOf(db);
	const list = options.migrations ?? MIGRATIONS[dialect];
	const pending = new Set(await pendingMigrations(db, list));
	const applied: string[] = [];
	for (const migration of list) {
		if (!pending.has(migration.tag)) continue;
		await db.transaction(async (tx) => {
			for (const statement of migration.sql.split(BREAKPOINT)) {
				if (statement.trim() === "") continue;
				const dropped = dialect === "sqlite" ? droppedTable(statement) : null;
				if (dropped) {
					const hit = await dependentsOf(tx, dropped);
					if (hit.length > 0)
						throw new OcicatError(
							"conflict",
							{
								es: `La migración ${migration.tag} de Ocicat no se aplicó: al borrar la tabla ${dropped} borraría o cambiaría filas de ${hit.join(", ")} (dentro de la transacción las claves foráneas no se pueden apagar). No se tocó ningún dato; esta versión de Ocicat trae una migración defectuosa.`,
								en: `Ocicat migration ${migration.tag} was not applied: dropping the table ${dropped} would delete or change rows of ${hit.join(", ")} (foreign keys cannot be turned off inside a transaction). No data was touched; this version of Ocicat ships a faulty migration.`,
							},
							{ tag: migration.tag, tables: hit },
						);
				}
				await execRaw(tx, sql.raw(statement));
			}
			await execRaw(
				tx,
				sql`INSERT INTO __ocicat_migrations (tag, applied_at) VALUES (${migration.tag}, ${Date.now()})`,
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

// Apart from Community's: `migrate` never reads it, so Ocicat boots the same
// with or without an extension's rows and tables.
const EXT_CONTROL_TABLE: Record<Dialect, SQL> = {
	sqlite: sql`CREATE TABLE IF NOT EXISTS __ocicat_ext_migrations (ext text NOT NULL, tag text NOT NULL, applied_at integer NOT NULL, PRIMARY KEY (ext, tag))`,
	postgres: sql`CREATE TABLE IF NOT EXISTS __ocicat_ext_migrations (ext text NOT NULL, tag text NOT NULL, applied_at bigint NOT NULL, PRIMARY KEY (ext, tag))`,
};

/**
 * The tables that point at `table` with a foreign key that acts when their
 * parent's rows go (SQLite).
 */
async function dependentsOf(tx: Db, table: string): Promise<string[]> {
	const rows = await rowsRaw<{ name: string }>(
		tx,
		sql`SELECT DISTINCT m.name AS name FROM sqlite_master AS m JOIN pragma_foreign_key_list(m.name) AS f WHERE m.type = 'table' AND lower(f."table") = ${table} AND lower(m.name) <> ${table} AND f.on_delete IN ('CASCADE', 'SET NULL', 'SET DEFAULT') ORDER BY name`,
	);
	return rows.map((r) => r.name);
}

/**
 * Applies an extension's pending migrations, oldest first, each one in its
 * own `runTx` (atomic, DDL included), and records them in
 * `__ocicat_ext_migrations` under `extId`. The whole list is checked before
 * anything runs (`extensionSql.ts`, `validation` otherwise): one statement
 * per chunk, of a head on the allow-list, only on the extension's tables
 * `ext_<id with _>_*` (and, on SQLite, drizzle-kit's `__new_ext_<id>_*`), so
 * a future table of Community never collides, and no foreign key to another
 * table. A tag of the extension that `list` does not know means data of a
 * newer version of it: `conflict`, nothing applied; an empty list is checked
 * too. `beforeApplying` runs once, before the first migration, only when
 * there is something to apply (the server's copy of the SQLite file). Safe to
 * call repeatedly.
 *
 * On SQLite foreign keys cannot be off inside a transaction
 * (`PRAGMA foreign_keys=OFF` does nothing there): when a migration replaces
 * a table, with that PRAGMA or written by hand, and dropping the old one
 * would delete or empty another table's rows through a foreign key, that
 * migration fails (`validation`) and is rolled back.
 */
export async function migrateExtension(
	ctx: Ctx,
	extId: string,
	list: readonly Migration[],
	options: { beforeApplying?: () => Promise<void> } = {},
): Promise<{ applied: string[] }> {
	if (!EXTENSION_ID.test(extId))
		throw new OcicatError("validation", {
			es: `Id de extensión no válido: ${extId}.`,
			en: `Invalid extension id: ${extId}.`,
		});
	const prefix = `ext_${extId}_`;
	const dialect = dialectOf(ctx.db);
	const checked = new Map<string, ExtensionMigration>();
	for (const { tag, sql: text } of list) {
		if (checked.has(tag))
			throw new OcicatError(
				"validation",
				{
					es: `El módulo ${extId} trae la migración ${tag} repetida: cada una lleva su propio nombre.`,
					en: `The module ${extId} has the migration ${tag} twice: each one needs its own name.`,
				},
				{ tag },
			);
		try {
			checked.set(
				tag,
				readExtensionMigration(text.split(BREAKPOINT), dialect, prefix),
			);
		} catch (e) {
			if (!(e instanceof RefusedSql)) throw e;
			throw new OcicatError(
				"validation",
				{
					es: `La migración ${tag} del módulo ${extId} no se puede aplicar: ${e.text.es}.`,
					en: `The migration ${tag} of the module ${extId} cannot be applied: it ${e.text.en}.`,
				},
				{ tag },
			);
		}
	}
	const appliedOf = async (tx: Db) =>
		(
			await rowsRaw<{ tag: string }>(
				tx,
				sql`SELECT tag FROM __ocicat_ext_migrations WHERE ext = ${extId}`,
			)
		).map((r) => r.tag);
	// Read with the tx (PGlite answers no read through ctx.db while one is open).
	const pending = await runTx(ctx, async (tx) => {
		await execRaw(tx, EXT_CONTROL_TABLE[dialectOf(tx)]);
		const applied = await appliedOf(tx);
		const known = new Set(list.map((m) => m.tag));
		const unknown = applied.filter((tag) => !known.has(tag));
		if (unknown.length > 0)
			throw new OcicatError(
				"conflict",
				{
					es: `La base de datos tiene datos de una versión más nueva del módulo ${extId}. Actualiza el módulo antes de activarlo.`,
					en: `The database has data from a newer version of the module ${extId}. Update the module before turning it on.`,
				},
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
			const ready = checked.get(migration.tag);
			if (!ready) throw new Error(`unchecked migration ${migration.tag}`);
			for (const statement of ready.statements) {
				if (dialect === "sqlite" && ready.replaces)
					for (const table of statement.drops) {
						const hit = await dependentsOf(tx, table);
						if (hit.length > 0)
							throw new OcicatError(
								"validation",
								{
									es: `La migración ${migration.tag} del módulo ${extId} reemplaza tablas y, al borrar ${table}, borraría o vaciaría filas de ${hit.join(", ")}: dentro de la transacción las claves foráneas no se pueden apagar (PRAGMA foreign_keys=OFF no tiene efecto). Reescríbela para conservar esas filas.`,
									en: `The migration ${migration.tag} of the module ${extId} replaces tables and, by dropping ${table}, would delete or empty rows of ${hit.join(", ")}: foreign keys cannot be turned off inside a transaction (PRAGMA foreign_keys=OFF has no effect). Rewrite it to keep those rows.`,
								},
								{ tag: migration.tag, tables: hit },
							);
					}
				await execRaw(tx, sql.raw(statement.sql));
			}
			await execRaw(
				tx,
				sql`INSERT INTO __ocicat_ext_migrations (ext, tag, applied_at) VALUES (${extId}, ${migration.tag}, ${ctx.now()})`,
			);
			return true;
		});
		if (ran) done.push(migration.tag);
	}
	return { applied: done };
}
