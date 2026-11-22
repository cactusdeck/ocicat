// A module may throw anything, and reading what it threw can throw again: a
// `message` or `stack` getter, a `toString`, a proxy's `instanceof`, a revoked
// proxy. A catch that may hold such a value reads it only through here.

/** What stands for a value that cannot be read. */
export const UNREADABLE = "un error que no se puede leer";

/** The message of what was thrown, as plain text. Never throws. */
export function thrownMessage(thrown: unknown): string {
	try {
		return String(thrown instanceof Error ? thrown.message : thrown);
	} catch {
		return UNREADABLE;
	}
}

/** The stack of what was thrown, or nothing. Never throws. */
export function thrownStack(thrown: unknown): string {
	try {
		return thrown instanceof Error ? String(thrown.stack ?? "") : "";
	} catch {
		return "";
	}
}
