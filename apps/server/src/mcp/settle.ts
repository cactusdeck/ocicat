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

/**
 * A cancelled request gets an error as its response, so that the SDK answers
 * its HTTP request (with the real answers of the rest of a batch). Call it
 * once the server is connected: the SDK then knows every id of the message.
 */
export function answerCancelled(
	transport: WebStandardStreamableHTTPServerTransport,
): void {
	const receive = transport.onmessage;
	transport.onmessage = (message, extra) => {
		receive?.(message, extra);
		if (!("method" in message) || message.method !== "notifications/cancelled")
			return;
		const id = message.params?.requestId;
		if (typeof id !== "string" && typeof id !== "number") return;
		transport
			.send({
				jsonrpc: "2.0",
				id,
				error: { code: ErrorCode.ConnectionClosed, message: CANCELLED },
			})
			// Answered already, or never asked: there is nobody to tell.
			.catch(() => {});
	};
}
