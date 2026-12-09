// A module may throw anything, and reading what it threw can throw again: a
// `message` or `stack` getter, a `toString`, a proxy's `instanceof`, a revoked
// proxy. A catch that may hold such a value reads it only through here.
import { type ErrorCode, HTTP_STATUS, OcicatError, type Text } from "./errors";

// A global of every runtime Ocicat runs in (Node, browsers), outside lib ES2023.
declare function structuredClone<T>(value: T): T;

/** What stands for a value that cannot be read. */
export const UNREADABLE = "an error that cannot be read";

/** The message of what was thrown, as plain text. Never throws. */
export function thrownMessage(thrown: unknown): string {
	try {
		return String(thrown instanceof Error ? thrown.message : thrown);
	} catch {
		return UNREADABLE;
	}
}

/**
 * What was thrown, in both languages: an `OcicatError`'s own two (read as
 * `readableError` reads them), anything else its message for both. Never throws.
 */
export function thrownText(thrown: unknown): Text {
	const known = rebuiltOcicat(thrown);
	if (known) return known.text;
	const message = thrownMessage(thrown);
	return { es: message, en: message };
}

/** The stack of what was thrown, or nothing. Never throws. */
export function thrownStack(thrown: unknown): string {
	try {
		return thrown instanceof Error ? String(thrown.stack ?? "") : "";
	} catch {
		return "";
	}
}

/** A copy that holds no getter, proxy or function of the original, or nothing. */
function copied<T>(value: T): T | undefined {
	try {
		return structuredClone(value);
	} catch {
		return undefined;
	}
}

/** Both languages of `thrown.text`, read once, when both are strings; else `message`. */
function textOf(thrown: OcicatError, message: string): Text | string {
	try {
		const text: unknown = thrown.text;
		if (typeof text !== "object" || text === null) return message;
		const { es, en } = text as { es?: unknown; en?: unknown };
		return typeof es === "string" && typeof en === "string"
			? { es, en }
			: message;
	} catch {
		return message;
	}
}

/** A known `OcicatError` rebuilt from plain reads, or `null`. */
function rebuiltOcicat(thrown: unknown): OcicatError | null {
	try {
		if (!(thrown instanceof OcicatError)) return null;
		const { code, message } = thrown;
		if (typeof code !== "string" || !Object.hasOwn(HTTP_STATUS, code))
			return null;
		if (typeof message !== "string") return null;
		const raw = thrown.details;
		const details =
			raw !== null && typeof raw === "object" ? copied(raw) : undefined;
		return new OcicatError(code as ErrorCode, textOf(thrown, message), details);
	} catch {
		return null;
	}
}

/** A ZodError (duck-typed, as the server reads it) with its issues copied, or `null`. */
function rebuiltZod(thrown: unknown): Error | null {
	try {
		if (!(thrown instanceof Error) || thrown.name !== "ZodError") return null;
		const issues = (thrown as { issues?: unknown }).issues;
		if (!Array.isArray(issues)) return null;
		const copy = copied(issues);
		if (!copy) return null;
		const out = new Error(thrownMessage(thrown));
		out.name = "ZodError";
		return Object.assign(out, { issues: copy });
	} catch {
		return null;
	}
}

/**
 * What was thrown, as a fresh error that reads safely all the way down: an
 * `OcicatError` keeps its code, both languages of its text and (copyable)
 * details, so a module may still refuse a write with `validation`; a
 * ZodError keeps its issues;
 * anything else becomes an `Error` with the message and stack it had, or
 * `UNREADABLE`. Never throws.
 */
export function readableError(thrown: unknown): Error {
	const known = rebuiltOcicat(thrown) ?? rebuiltZod(thrown);
	if (known) return known;
	const out = new Error(thrownMessage(thrown));
	const stack = thrownStack(thrown);
	if (stack) out.stack = stack;
	return out;
}
