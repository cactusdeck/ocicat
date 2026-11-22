import type { ExtensionCall } from "../extensions/host";
import { SESSION_COOKIE } from "./session";

// What crosses the boundary between Pulso and a module's routes.

/** A Bearer anywhere in an `Authorization`, also one Pulso would not read. */
const BEARER_WORD = /\bbearer\b/i;

export const carriesBearer = (headers: Headers): boolean =>
	BEARER_WORD.test(headers.get("authorization") ?? "");

/**
 * The headers a module gets: never Pulso's session cookie nor a Bearer, and
 * for a public post no cookie and no `Authorization` at all.
 */
export function forwardedHeaders(sent: Headers, publicPost: boolean): Headers {
	const headers = new Headers(sent);
	if (publicPost || carriesBearer(sent)) headers.delete("authorization");
	if (publicPost) headers.delete("cookie");
	const cookie = headers.get("cookie");
	if (cookie?.includes(SESSION_COOKIE)) {
		const others = cookie
			.split(";")
			.map((pair) => pair.trim())
			.filter((pair) => pair !== "" && !pair.includes(SESSION_COOKIE));
		if (others.length > 0) headers.set("cookie", others.join("; "));
		else headers.delete("cookie");
	}
	return headers;
}

/**
 * What a module threw, as an `Error`: Hono's `onError` only takes those.
 * Anything else is told by its text if it is one, else only by its type (an
 * object may carry secrets).
 */
export function moduleError(id: string, thrown: unknown): Error {
	if (thrown instanceof Error) return thrown;
	const what =
		typeof thrown === "string"
			? thrown
			: thrown === null
				? "null"
				: typeof thrown;
	return new Error(`[ext:${id}] lanzó algo que no es un Error: ${what}`);
}

/** All a client may learn of a body that did not end well. */
const CUT = "La respuesta se cortó";

/**
 * `res`, leaving `call` when its body has been sent, has failed or was
 * abandoned. A body that fails is logged here and cut with a constant: the
 * Node listener writes the error's message to the socket. One still open at
 * the 5 s bound is cancelled and cut.
 */
export function untilSent(res: Response, call: ExtensionCall): Response {
	if (!res.body) {
		call.leave();
		return res;
	}
	const reader = res.body.getReader();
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
		reader.cancel().catch(() => {});
		finish();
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
					else if (chunk instanceof Uint8Array) controller.enqueue(chunk);
					else throw new Error("un trozo que no es bytes ni texto");
				} catch (thrown) {
					if (over) return;
					const err = moduleError(call.ext.id, thrown);
					console.error(
						`[pulso] [ext:${call.ext.id}] falló el cuerpo de una respuesta: ${err.message}`,
						err.stack ?? "",
					);
					cut();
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
	const sent = new Response(body, res);
	call.onAbandon(cut);
	return sent;
}
