import { t } from "../i18n";

export type ApiErrorCode =
	| "unauthenticated"
	| "forbidden"
	| "not_found"
	| "conflict"
	| "validation"
	| "rate_limited"
	| "expired"
	| "network"
	| "unknown";

const KNOWN = new Set<string>([
	"unauthenticated",
	"forbidden",
	"not_found",
	"conflict",
	"validation",
	"rate_limited",
	"expired",
]);

export class ApiError extends Error {
	readonly code: ApiErrorCode | (string & {});
	readonly status: number;
	readonly details?: Record<string, unknown>;

	constructor(
		code: ApiError["code"],
		message: string,
		status: number,
		details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "ApiError";
		this.code = code;
		this.status = status;
		if (details !== undefined) this.details = details;
	}
}

export const API_BASE = "/api/v1";

async function readError(res: Response): Promise<ApiError> {
	try {
		const body = (await res.json()) as {
			error?: { code?: unknown; message?: unknown; details?: unknown };
		};
		const e = body.error;
		if (e && typeof e.code === "string" && typeof e.message === "string") {
			const details =
				e.details && typeof e.details === "object"
					? (e.details as Record<string, unknown>)
					: undefined;
			return new ApiError(
				KNOWN.has(e.code) ? e.code : "unknown",
				e.message,
				res.status,
				details,
			);
		}
	} catch {
		// not JSON
	}
	return new ApiError("unknown", t("errors.generic"), res.status);
}

/** JSON in, JSON out. 204 resolves `undefined`; failures throw {@link ApiError}. */
export async function api<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	const headers = new Headers({ accept: "application/json" });
	const init: RequestInit = { method, credentials: "same-origin", headers };
	if (body !== undefined) {
		headers.set("content-type", "application/json");
		init.body = JSON.stringify(body);
	}
	let res: Response;
	try {
		res = await fetch(`${API_BASE}${path}`, init);
	} catch {
		throw new ApiError("network", t("errors.network"), 0);
	}
	if (!res.ok) throw await readError(res);
	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}
