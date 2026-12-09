import type { ErrorCode } from "@cactusdeck/pulso-shared";
import { currentLocale, t } from "../i18n";

/** Codes the server sends (shared ErrorCode + its catch-all `internal`) and the two client-only ones. */
export type ApiErrorCode = ErrorCode | "internal" | "network" | "unknown";

// Typed as a Record so adding a code to the shared ErrorCode breaks the build until it is listed here.
const SERVER_CODES: Record<ErrorCode | "internal", true> = {
	unauthenticated: true,
	forbidden: true,
	not_found: true,
	conflict: true,
	validation: true,
	rate_limited: true,
	expired: true,
	setup_token_required: true,
	storage_full: true,
	too_large: true,
	timeout: true,
	internal: true,
};

const isServerCode = (code: string): code is ErrorCode | "internal" =>
	Object.hasOwn(SERVER_CODES, code);

export class ApiError extends Error {
	readonly code: ApiErrorCode;
	readonly status: number;
	readonly details?: Record<string, unknown>;

	constructor(
		code: ApiErrorCode,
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
				isServerCode(e.code) ? e.code : "unknown",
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

/**
 * `headers` plus the language on screen, so the server's errors arrive in it
 * (`Accept-Language`; the server answers English without one).
 */
function inLanguage(headers: HeadersInit | undefined): Headers {
	const out = new Headers(headers);
	out.set("accept-language", currentLocale());
	return out;
}

async function send<T>(
	path: string,
	init: RequestInit,
	base: string = API_BASE,
): Promise<T> {
	let res: Response;
	try {
		res = await fetch(`${base}${path}`, {
			...init,
			headers: inLanguage(init.headers),
		});
	} catch (e) {
		rethrowIfAborted(e);
		throw new ApiError("network", t("errors.network"), 0);
	}
	if (!res.ok) throw await readError(res);
	if (res.status === 204) return undefined as T;
	try {
		return (await res.json()) as T;
	} catch (e) {
		rethrowIfAborted(e);
		// A SyntaxError means the 2xx body was not JSON (SPA fallback, proxy page, empty body);
		// anything else is the connection dying mid-body.
		if (e instanceof SyntaxError) {
			throw new ApiError("unknown", t("errors.generic"), res.status);
		}
		throw new ApiError("network", t("errors.network"), 0);
	}
}

/** JSON in, JSON out. 204 resolves `undefined`; failures throw {@link ApiError}. */
export async function api<T>(
	method: string,
	path: string,
	body?: unknown,
	opts: { signal?: AbortSignal } = {},
): Promise<T> {
	const headers = new Headers({ accept: "application/json" });
	const init: RequestInit = { method, credentials: "same-origin", headers };
	if (opts.signal) init.signal = opts.signal;
	if (body !== undefined) {
		headers.set("content-type", "application/json");
		init.body = JSON.stringify(body);
	}
	return send<T>(path, init);
}

/**
 * GET of a public document served outside `/api/v1` (such as `/.well-known/ocicat.json`): no session needed.
 * Always revalidated (a cheap 304): the server lets a proxy or CDN keep it for a minute, but this page
 * must not show the brand from before a change it was just told about.
 */
export function publicGet<T>(path: string, signal: AbortSignal): Promise<T> {
	return send<T>(
		path,
		{
			method: "GET",
			cache: "no-cache",
			headers: { accept: "application/json" },
			signal,
		},
		"",
	);
}

/**
 * GET under `/api/v1` as nobody: no cookie goes, signed in or not (the public board). Same answers
 * and errors as {@link api}.
 */
export function anonymousGet<T>(path: string, signal: AbortSignal): Promise<T> {
	return send<T>(path, {
		method: "GET",
		credentials: "omit",
		headers: { accept: "application/json" },
		signal,
	});
}

/** POST a file as the request body, its name in `?name=`. Same answers and errors as {@link api}. */
export function upload<T>(path: string, file: Blob, name: string): Promise<T> {
	const headers = new Headers({
		accept: "application/json",
		"content-type": file.type || "application/octet-stream",
	});
	const url = `${path}${path.includes("?") ? "&" : "?"}name=${encodeURIComponent(name)}`;
	return send<T>(url, {
		method: "POST",
		credentials: "same-origin",
		headers,
		body: file,
	});
}

/**
 * {@link upload} that reports how much of the file has left (0–1), for a progress bar: `fetch`
 * cannot say it, so this one goes through `XMLHttpRequest`. Same answers and errors as {@link api}.
 */
export function uploadWithProgress<T>(
	path: string,
	file: Blob,
	name: string,
	onProgress: (sent: number) => void,
): Promise<T> {
	const url = `${API_BASE}${path}${path.includes("?") ? "&" : "?"}name=${encodeURIComponent(name)}`;
	return new Promise<T>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		// Same origin: the session cookie goes as with `fetch`'s "same-origin".
		xhr.open("POST", url);
		xhr.setRequestHeader("accept", "application/json");
		xhr.setRequestHeader("accept-language", currentLocale());
		xhr.setRequestHeader(
			"content-type",
			file.type || "application/octet-stream",
		);
		xhr.upload.addEventListener("progress", (e) => {
			if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
		});
		xhr.addEventListener("error", () =>
			reject(new ApiError("network", t("errors.network"), 0)),
		);
		xhr.addEventListener("load", () => {
			// The answer is read the way `send` reads a fetch response.
			const res = new Response(xhr.status === 204 ? null : xhr.responseText, {
				status: xhr.status,
			});
			if (!res.ok) {
				void readError(res).then(reject);
				return;
			}
			onProgress(1);
			if (xhr.status === 204) return resolve(undefined as T);
			try {
				resolve(JSON.parse(xhr.responseText) as T);
			} catch {
				reject(new ApiError("unknown", t("errors.generic"), xhr.status));
			}
		});
		xhr.send(file);
	});
}

/** An aborted request is not a failure: rethrow it untouched so TanStack Query can cancel cleanly. */
function rethrowIfAborted(e: unknown): void {
	if (e instanceof DOMException && e.name === "AbortError") throw e;
}
