export type ErrorCode =
	| "unauthenticated"
	| "forbidden"
	| "not_found"
	| "conflict"
	| "validation"
	| "rate_limited"
	| "expired";

export const HTTP_STATUS: Record<ErrorCode, number> = {
	unauthenticated: 401,
	forbidden: 403,
	not_found: 404,
	conflict: 409,
	validation: 422,
	rate_limited: 429,
	expired: 410,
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
