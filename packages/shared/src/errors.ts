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

export class PulsoError extends Error {
	readonly code: ErrorCode;
	readonly details?: Record<string, unknown>;

	constructor(
		code: ErrorCode,
		message: string,
		details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "PulsoError";
		this.code = code;
		if (details !== undefined) this.details = details;
	}
}

/** The one 401 for "no usable session", so every layer words it the same. */
export const unauthenticated = () =>
	new PulsoError("unauthenticated", "Inicia sesión para continuar");

const MiB = 1024 * 1024;

/** A body past its limit of `max` bytes (named in MB, or in KB under 1 MB). */
export const tooLarge = (max: number) =>
	new PulsoError(
		"too_large",
		`El archivo supera el máximo de ${max >= MiB ? `${Math.floor(max / MiB)} MB` : `${Math.round(max / 1024)} KB`}`,
		{ field: "file", max },
	);

/** A body that did not finish arriving in time. */
export const bodyTimeout = () =>
	new PulsoError(
		"timeout",
		"La subida tardó demasiado en llegar. Inténtalo de nuevo.",
	);

/** A body with no bytes at all. */
export const emptyBody = () =>
	new PulsoError("validation", "El archivo está vacío", { field: "file" });
