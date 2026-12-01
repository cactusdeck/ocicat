// The `/api/v1` client of the specs. It lives apart from support.ts (which loads the dictionaries,
// axe and the MCP client) so a plain Node test can drive it: it imports only types.
import type { APIRequestContext, PlaywrightWorkerArgs } from "@playwright/test";

export interface Api {
	baseURL: string;
	request: APIRequestContext;
	get<T>(path: string): Promise<T>;
	post<T>(path: string, body?: unknown): Promise<T>;
	put<T>(path: string, body: unknown): Promise<T>;
	patch<T>(path: string, body: unknown): Promise<T>;
	dispose(): Promise<void>;
}

/** The part of a path or a URL that is a one-time token: what follows `by-token/`. */
const TOKEN_IN_PATH = /(by-token\/)[^/\s?#"'`]+/g;

/**
 * `text` with the token of every one-time path (`…/by-token/<token>/…`) replaced by `…`: an error
 * of a call to such a path must not print the link, which would still work (test-results, CI).
 */
export const withoutTokens = (text: string): string =>
	text.replace(TOKEN_IN_PATH, "$1…");

/** A client for `/api/v1` with its own cookie jar; every call must succeed or it throws. */
export async function openApi(
	playwright: Pick<PlaywrightWorkerArgs["playwright"], "request">,
	baseURL: string,
): Promise<Api> {
	const request = await playwright.request.newContext({
		baseURL,
		// A state-changing request must come from the public URL (CSRF check).
		extraHTTPHeaders: { origin: baseURL },
	});
	async function send<T>(
		method: "get" | "post" | "put" | "patch",
		path: string,
		body?: unknown,
	): Promise<T> {
		const where = `${method.toUpperCase()} ${withoutTokens(path)}`;
		let response: Awaited<ReturnType<APIRequestContext["get"]>>;
		let text: string;
		try {
			response = await request[method](`/api/v1${path}`, {
				...(body === undefined ? {} : { data: body }),
			});
			text = await response.text();
		} catch (error) {
			// Playwright's own message carries the call log, with the whole URL.
			throw new Error(
				`${where}: ${withoutTokens(error instanceof Error ? error.message : String(error))}`,
			);
		}
		if (!response.ok())
			throw new Error(`${where}: ${response.status()} ${withoutTokens(text)}`);
		return (text === "" ? undefined : JSON.parse(text)) as T;
	}
	return {
		baseURL,
		request,
		get: (path) => send("get", path),
		post: (path, body) => send("post", path, body),
		put: (path, body) => send("put", path, body),
		patch: (path, body) => send("patch", path, body),
		dispose: () => request.dispose(),
	};
}
