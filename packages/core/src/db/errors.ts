// libSQL reports a constraint failure as a LibsqlError with
// code "SQLITE_CONSTRAINT" and the extended SQLite code in `rawCode`;
// PostgreSQL (postgres-js, PGlite) as an error whose `code` is the SQLSTATE,
// "23505" for a unique or primary-key violation. Drizzle wraps either in a
// DrizzleQueryError and keeps it in `cause`.
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_UNIQUE = 2067;
const PG_UNIQUE_VIOLATION = "23505";
const MAX_DEPTH = 5;

/**
 * True when `err` (or an error in its `cause` chain) is a unique or
 * primary-key violation. Any other failure (busy, foreign key, IO) is not.
 */
export function isUniqueViolation(err: unknown): boolean {
	let current: unknown = err;
	for (let depth = 0; depth < MAX_DEPTH; depth++) {
		if (typeof current !== "object" || current === null) return false;
		const e = current as { code?: unknown; rawCode?: unknown; cause?: unknown };
		if (e.code === PG_UNIQUE_VIOLATION) return true;
		if (
			typeof e.code === "string" &&
			e.code.startsWith("SQLITE_CONSTRAINT") &&
			(e.rawCode === SQLITE_CONSTRAINT_UNIQUE ||
				e.rawCode === SQLITE_CONSTRAINT_PRIMARYKEY ||
				e.code === "SQLITE_CONSTRAINT_UNIQUE" ||
				e.code === "SQLITE_CONSTRAINT_PRIMARYKEY")
		)
			return true;
		current = e.cause;
	}
	return false;
}
