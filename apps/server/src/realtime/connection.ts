import type { Socket } from "node:net";
import type { WebSocket } from "ws";

/**
 * What the hub needs from a socket, so the hub knows nothing about `ws`.
 * `outboxBytes` is what has been handed to the socket and not yet taken by the
 * peer (the library's queue and the kernel-facing stream buffer).
 */
export interface Link {
	send(text: string): void;
	close(code: number, reason: string): void;
	/** Drops the TCP connection now (used when a peer does not finish the close handshake). */
	terminate(): void;
	outboxBytes(): number;
	/** Resolves once the socket is fully closed. */
	readonly closed: Promise<void>;
}

export function linkFor(ws: WebSocket, socket: Socket): Link {
	const closed = new Promise<void>((resolve) => {
		ws.once("close", () => resolve());
	});
	return {
		closed,
		send: (text) => ws.send(text),
		close: (code, reason) => ws.close(code, reason),
		terminate: () => ws.terminate(),
		// `bufferedAmount` already includes the stream's writable length; take the
		// larger of the two views rather than adding them twice.
		outboxBytes: () => Math.max(ws.bufferedAmount, socket.writableLength),
	};
}
