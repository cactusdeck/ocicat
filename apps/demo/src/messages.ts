// What the page and the demo's worker say to each other besides fetch: the
// live connection (the web app's WebSocket, carried by `postMessage`) and the
// demo's state.

export type ToWorker =
	| { kind: "live-open"; id: string }
	| { kind: "live-send"; id: string; data: string }
	| { kind: "live-close"; id: string }
	/** Is this connection still known? (A worker that restarted has forgotten it.) */
	| { kind: "live-check"; id: string }
	/** The page is loaded but not controlled (a hard reload): take it. */
	| { kind: "claim" }
	/** The page's language picks the seed the first time the demo opens. */
	| { kind: "status"; language: "es" | "en" };

export type FromWorker =
	| { kind: "live-opened"; id: string }
	| { kind: "live-message"; id: string; data: string }
	| { kind: "live-closed"; id: string; code: number; reason: string }
	| { kind: "status"; persistent: boolean };

export const isFromWorker = (data: unknown): data is FromWorker =>
	typeof data === "object" &&
	data !== null &&
	typeof (data as { kind?: unknown }).kind === "string";
