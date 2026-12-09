import type { Locale } from "./schemas/common";

export type ErrorCode =
	| "unauthenticated"
	| "forbidden"
	| "not_found"
	| "conflict"
	| "validation"
	| "rate_limited"
	| "expired"
	| "setup_token_required"
	| "storage_full"
	/** A body over its size limit. */
	| "too_large"
	/** A body that did not arrive in time. */
	| "timeout";

export const HTTP_STATUS: Record<ErrorCode, number> = {
	unauthenticated: 401,
	forbidden: 403,
	not_found: 404,
	conflict: 409,
	validation: 422,
	rate_limited: 429,
	expired: 410,
	setup_token_required: 403,
	storage_full: 507,
	too_large: 413,
	timeout: 408,
};

/** A text a person reads, in both languages Ocicat speaks. */
export type Text = { readonly es: string; readonly en: string };

/** The language of whatever has no preference: a request without `Accept-Language`, a mail to nobody in particular. */
export const DEFAULT_LOCALE: Locale = "en";

/** `text` in `locale`; a plain string is the same in both. */
export function textIn(text: Text | string, locale: Locale): string {
	return typeof text === "string" ? text : text[locale];
}

/** The most of an `Accept-Language` header that is read: anything after it is ignored. */
const ACCEPT_LANGUAGE_MAX = 1024;
/** An RFC 9110 weight: `0` to `1`, with up to three decimals. */
const WEIGHT = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/**
 * The language of an `Accept-Language` header (RFC 9110): of the entries for
 * Spanish and English, the one with the highest weight, the first one on a
 * tie. An entry with weight 0 or with a weight that is not one is left out;
 * `*`, other languages and a header with neither give {@link DEFAULT_LOCALE}.
 * Only the first 1 KB is read.
 */
export function preferredLocale(
	acceptLanguage: string | null | undefined,
): Locale {
	if (typeof acceptLanguage !== "string") return DEFAULT_LOCALE;
	let header = acceptLanguage;
	if (header.length > ACCEPT_LANGUAGE_MAX) {
		// The last entry may be cut in half: it is dropped with what follows.
		header = header.slice(0, ACCEPT_LANGUAGE_MAX);
		header = header.slice(0, Math.max(0, header.lastIndexOf(",")));
	}
	let best: Locale | null = null;
	let bestWeight = 0;
	for (const entry of header.split(",")) {
		const [range = "", ...params] = entry.split(";");
		const primary = range.trim().toLowerCase().split("-")[0];
		if (primary !== "es" && primary !== "en") continue;
		let weight = 1;
		let valid = true;
		for (const param of params) {
			const eq = param.indexOf("=");
			const name = eq < 0 ? param : param.slice(0, eq);
			if (name.trim().toLowerCase() !== "q") continue;
			const value = eq < 0 ? "" : param.slice(eq + 1).trim();
			if (!WEIGHT.test(value)) {
				valid = false;
				break;
			}
			weight = Number(value);
		}
		if (!valid || weight <= 0) continue;
		if (weight > bestWeight) {
			best = primary;
			bestWeight = weight;
		}
	}
	return best ?? DEFAULT_LOCALE;
}

/** Both sides of `value` when it is a `Text`, each read once; else `null`. */
function asText(value: unknown): Text | null {
	if (typeof value !== "object" || value === null) return null;
	const { es, en } = value as { es?: unknown; en?: unknown };
	return typeof es === "string" && typeof en === "string" ? { es, en } : null;
}

/**
 * A `Text` inside stored JSON (an import's warnings, say): a `Text`, or (as
 * older rows hold) a plain string, which then stands for both languages;
 * anything else is `null`.
 */
export function storedText(value: unknown): Text | null {
	if (typeof value === "string") return { es: value, en: value };
	return asText(value);
}

/**
 * A text the server stored for a person to read later: a JSON `Text`, or (as
 * older rows hold) plain text, which then stands for both languages.
 */
export function parseStoredText(raw: string | null): Text | null {
	if (raw === null) return null;
	try {
		const text = asText(JSON.parse(raw));
		if (text) return text;
	} catch {
		// plain text
	}
	return { es: raw, en: raw };
}

/** `message` as a `Text` with two strings, each side read once. */
function bothSides(message: Text | string, fallback: string): Text {
	if (typeof message === "string") return { es: message, en: message };
	const { es, en } = message as { es?: unknown; en?: unknown };
	const one = typeof es === "string" ? es : typeof en === "string" ? en : null;
	return {
		es: typeof es === "string" ? es : (one ?? fallback),
		en: typeof en === "string" ? en : (one ?? fallback),
	};
}

export class OcicatError extends Error {
	readonly code: ErrorCode;
	/** What a person reads, in both languages; `message` is its English side. */
	readonly text: Text;
	readonly details?: Record<string, unknown>;

	/**
	 * `message` as a plain string is served unchanged in both languages. A
	 * `Text` side that is no string (an untyped module's) takes the other
	 * side, and the code when neither is one.
	 */
	constructor(
		code: ErrorCode,
		message: Text | string,
		details?: Record<string, unknown>,
	) {
		const text = bothSides(message, code);
		super(text.en);
		this.name = "OcicatError";
		this.code = code;
		this.text = Object.freeze(text);
		if (details !== undefined) this.details = details;
	}
}

/**
 * `err` again with `extra` added to its details: the same code and both
 * languages. What a batch says to name the item that failed.
 */
export const withDetails = (
	err: OcicatError,
	extra: Record<string, unknown>,
): OcicatError =>
	new OcicatError(err.code, err.text, { ...err.details, ...extra });

/** The one 401 for "no usable session", so every layer words it the same. */
export const unauthenticated = () =>
	new OcicatError("unauthenticated", {
		es: "Inicia sesión para continuar",
		en: "Sign in to continue",
	});

const MiB = 1024 * 1024;

/** A body past its limit of `max` bytes (named in MB, or in KB under 1 MB). */
export const tooLarge = (max: number) => {
	const size =
		max >= MiB ? `${Math.floor(max / MiB)} MB` : `${Math.round(max / 1024)} KB`;
	return new OcicatError(
		"too_large",
		{
			es: `El archivo supera el máximo de ${size}`,
			en: `The file is over the ${size} limit`,
		},
		{ field: "file", max },
	);
};

/** A body that did not finish arriving in time. */
export const bodyTimeout = () =>
	new OcicatError("timeout", {
		es: "La subida tardó demasiado en llegar. Inténtalo de nuevo.",
		en: "The upload took too long to arrive. Try again.",
	});

/** A body with no bytes at all. */
export const emptyBody = () =>
	new OcicatError(
		"validation",
		{ es: "El archivo está vacío", en: "The file is empty" },
		{ field: "file" },
	);
