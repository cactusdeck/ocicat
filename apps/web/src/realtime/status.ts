/**
 * State of the live connection, outside React so the query client (which has no component) can
 * read it. `idle` = no connection is wanted (no workspace open): nothing to poll for.
 */
export type ConnectionState = "idle" | "connecting" | "live" | "offline";

let current: ConnectionState = "idle";
const listeners = new Set<() => void>();

export const connectionState = (): ConnectionState => current;

export function setConnectionState(next: ConnectionState): void {
	if (next === current) return;
	current = next;
	for (const l of [...listeners]) l();
}

export function subscribeConnection(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Without a live connection nobody tells the page what changed, so queries ask again by themselves. */
export const isPolling = (): boolean =>
	current === "connecting" || current === "offline";
