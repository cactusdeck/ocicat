import type { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";

// With `enableJsonResponse` the SDK answers an HTTP request only when each of
// its JSON-RPC requests has a response, and it sends none for one that was
// cancelled or whose session closed. These make every answer settle.

/** A request that stopped being wanted before it answered. */
export const CANCELLED = "Request was cancelled";

export interface Latch {
	/** Lets go of whoever waits, now and from now on. */
	release(): void;
	/**
	 * What `work` answers, or `instead()` as soon as this is released, if that
	 * is first. Released already: `work` is not even started.
	 */
	race<T>(work: () => Promise<T>, instead: () => T): Promise<T>;
}

export function createLatch(): Latch {
	let released = false;
	const waiting = new Set<() => void>();
	return {
		release() {
			released = true;
			for (const letGo of waiting) letGo();
			waiting.clear();
		},
		race(work, instead) {
			if (released) return Promise.resolve(instead());
			return new Promise((resolve, reject) => {
				const letGo = () => resolve(instead());
				waiting.add(letGo);
				work()
					.then(resolve, reject)
					.finally(() => waiting.delete(letGo));
			});
		},
	};
}

/** A request's or a response's id; `null` for a notification. */
const idOf = (message: object): string | number | null => {
	const id = (message as { id?: unknown }).id;
	return typeof id === "string" || typeof id === "number" ? id : null;
};

/**
 * A cancelled request gets an error as its response, so that the SDK answers
 * its HTTP request (with the real answers of the rest of a batch). A request
 * that already has its answer keeps it: the change it reports was made. Call
 * it once the server is connected.
 */
export function answerCancelled(
	transport: WebStandardStreamableHTTPServerTransport,
): void {
	/** Requests received and not answered yet. */
	const unanswered = new Set<string | number>();
	const receive = transport.onmessage;
	const send = transport.send.bind(transport);
	transport.send = (message, options) => {
		const id = idOf(message);
		if (!("method" in message) && id !== null) unanswered.delete(id);
		return send(message, options);
	};
	transport.onmessage = (message, extra) => {
		const id = idOf(message);
		if ("method" in message && id !== null) unanswered.add(id);
		receive?.(message, extra);
		if (!("method" in message) || message.method !== "notifications/cancelled")
			return;
		const cancelled = message.params?.requestId;
		if (typeof cancelled !== "string" && typeof cancelled !== "number") return;
		// After the rest of its message: a batch may bring the request after it,
		// and the SDK drops a cancelled request's answer only from then on.
		queueMicrotask(() => {
			if (!unanswered.has(cancelled)) return;
			transport
				.send({
					jsonrpc: "2.0",
					id: cancelled,
					error: { code: ErrorCode.ConnectionClosed, message: CANCELLED },
				})
				// Its session closed meanwhile: there is nobody to tell.
				.catch(() => {});
		});
	};
}
