import {
	thrownMessage,
	thrownStack,
	UNREADABLE,
} from "@cactusdeck/pulso-shared";
import type { ExtensionCall } from "../extensions/host";
import { OAUTH_COOKIE_NAMES } from "./routes/oauth";
import { SESSION_COOKIE_NAMES } from "./session";

// What crosses the boundary between Pulso and a module's routes.

/** A Bearer anywhere in an `Authorization`, also one Pulso would not read. */
const BEARER_WORD = /\bbearer\b/i;

export const carriesBearer = (headers: Headers): boolean =>
	BEARER_WORD.test(headers.get("authorization") ?? "");

/**
 * Pulso's own cookies: the session and the OAuth state (on https both are
 * `__Host-` with `Path=/`, so the browser sends them with every request).
 */
const PULSO_COOKIE_NAMES = [...SESSION_COOKIE_NAMES, ...OAUTH_COOKIE_NAMES];

/** A `Cookie` pair that mentions one of Pulso's cookies, under either name. */
const isPulsoPair = (pair: string): boolean =>
	PULSO_COOKIE_NAMES.some((name) => pair.includes(name));

/**
 * A pair without the spaces and tabs around it, the only blanks a `Cookie`
 * header has. Never `trim()`: it also takes U+00A0 and others, and a browser
 * sees no `__Host-` prefix behind those, so a sibling subdomain can plant
 * such a name; handed on without them it would pass for the prefixed one.
 */
const trimPair = (pair: string): string => pair.replace(/^[ \t]+|[ \t]+$/g, "");

/**
 * The headers a module gets: never Pulso's session cookie nor its OAuth
 * state cookie (under either name, whatever the installation uses) nor a
 * Bearer, and for a public post no cookie and no `Authorization` at all.
 * Otherwise a module's own cookies go through, their names as sent, except a
 * pair whose text mentions one of Pulso's cookie names.
 */
export function forwardedHeaders(sent: Headers, publicPost: boolean): Headers {
	const headers = new Headers(sent);
	if (publicPost || carriesBearer(sent)) headers.delete("authorization");
	if (publicPost) headers.delete("cookie");
	const cookie = headers.get("cookie");
	if (cookie !== null && isPulsoPair(cookie)) {
		const others = cookie
			.split(";")
			.map(trimPair)
			.filter((pair) => pair !== "" && !isPulsoPair(pair));
		if (others.length > 0) headers.set("cookie", others.join("; "));
		else headers.delete("cookie");
	}
	return headers;
}

/**
 * What a module threw, as an `Error`: Hono's `onError` only takes those.
 * Anything else is told by its text if it is one, else only by its type (an
 * object may carry secrets). Never throws; reading what it returns may, so
 * that goes through `thrown.ts` too.
 */
export function moduleError(id: string, thrown: unknown): Error {
	try {
		if (thrown instanceof Error) return thrown;
	} catch {
		return new Error(`[ext:${id}] threw ${UNREADABLE}`);
	}
	const what =
		typeof thrown === "string"
			? thrown
			: thrown === null
				? "null"
				: typeof thrown;
	return new Error(`[ext:${id}] threw something that is not an Error: ${what}`);
}

/** All a client may learn of a body that did not end well. */
const CUT = "The response was cut off";

/**
 * `res`, leaving `call` when its body has been sent, has failed or was
 * abandoned. A body that fails is logged here and cut with a constant: the
 * Node listener writes the error's message to the socket. One still open at
 * the 5 s bound is cancelled and cut. Throws what reading `res` throws, while
 * the caller can still answer it (the call is then the caller's to leave).
 */
export function untilSent(res: Response, call: ExtensionCall): Response {
	// Read here, all of it: a Response keeps its init and the Node listener
	// would read status, statusText and headers later, past every catch.
	const init: ResponseInit = {
		status: res.status,
		statusText: res.statusText,
		headers: new Headers(res.headers),
	};
	const source = res.body;
	if (!source) {
		const sent = new Response(null, init);
		call.leave();
		return sent;
	}
	const reader = source.getReader();
	const encoder = new TextEncoder();
	let over = false;
	let out: ReadableStreamDefaultController<Uint8Array> | undefined;
	const finish = () => {
		over = true;
		call.leave();
	};
	const cut = () => {
		if (over) return;
		out?.error(new Error(CUT));
		finish();
		reader.cancel().catch(() => {});
	};
	const body = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				out = controller;
			},
			async pull(controller) {
				try {
					const { done, value } = await reader.read();
					if (over) return;
					if (done) {
						controller.close();
						finish();
						return;
					}
					const chunk: unknown = value;
					if (typeof chunk === "string")
						controller.enqueue(encoder.encode(chunk));
					else if (chunk instanceof Uint8Array)
						// A copy, read here: the Node listener would send what reading it throws.
						controller.enqueue(new Uint8Array(chunk));
					else throw new Error("a chunk that is neither bytes nor text");
				} catch (thrown) {
					if (over) return;
					// First the constant and the call let go: what was thrown is only
					// read after, and only through what cannot throw.
					cut();
					const { id } = call.ext;
					const err = moduleError(id, thrown);
					console.error(
						`[pulso] [ext:${id}] a response body failed: ${thrownMessage(err)}`,
						thrownStack(err),
					);
				}
			},
			cancel(reason) {
				if (over) return;
				reader.cancel(reason).catch(() => {});
				finish();
			},
		},
		{ highWaterMark: 0 },
	);
	const sent = new Response(body, init);
	call.onAbandon(cut);
	return sent;
}
