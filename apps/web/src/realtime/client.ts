import {
	type ByeReason,
	EXTENSION_ID,
	type LiveEvent,
	type PresenceScope,
	type ServerMessage,
} from "@cactusdeck/pulso-shared";

export type RealtimeStatus = "live" | "connecting" | "offline";

const BASE_MS = 1000;
const CAP_MS = 30_000;
const EVENT_TYPES = new Set([
	"task",
	"comments",
	"project",
	"labels",
	"views",
	"members",
	"milestones",
	"notification",
	"me",
	"subscription",
	"mcp",
	"theme",
	"import",
	"ext",
	"presence",
]);
const BYE_REASONS = new Set<ByeReason>([
	"session",
	"access",
	"limit",
	"overflow",
	"shutdown",
]);

const str = (v: unknown): v is string => typeof v === "string" && v !== "";

/**
 * Reads a server message without zod (the schemas stay out of the initial chunk). Anything it does
 * not understand is ignored (null), as `parseServerMessage` does; the shapes are the ones the
 * shared schemas describe, and `client.test.ts` keeps both in step.
 */
export function parseMessage(raw: unknown): ServerMessage | null {
	let m: Record<string, unknown>;
	try {
		m = typeof raw === "string" ? JSON.parse(raw) : raw;
	} catch {
		return null;
	}
	if (!m || typeof m !== "object") return null;
	switch (m.kind) {
		case "hello":
			return str(m.connId) ? (m as unknown as ServerMessage) : null;
		case "ping":
			return { kind: "ping" };
		case "watching":
			return str(m.workspaceId) ? (m as unknown as ServerMessage) : null;
		case "bye":
			return BYE_REASONS.has(m.reason as ByeReason)
				? (m as unknown as ServerMessage)
				: null;
		case "event": {
			const e = m.event as Record<string, unknown> | undefined;
			if (!e || typeof e.type !== "string" || !EVENT_TYPES.has(e.type))
				return null;
			if (e.type === "presence")
				return typeof e.scope === "object" && Array.isArray(e.people)
					? (m as unknown as ServerMessage)
					: null;
			if (!str(e.workspaceId)) return null;
			if (e.type === "theme")
				return typeof e.version === "number" &&
					Number.isInteger(e.version) &&
					e.version >= 0
					? (m as unknown as ServerMessage)
					: null;
			if (e.type === "import")
				return str(e.importId) ? (m as unknown as ServerMessage) : null;
			if (e.type === "ext")
				return str(e.ext) &&
					EXTENSION_ID.test(e.ext) &&
					str(e.name) &&
					e.name.length <= 64 &&
					Array.isArray(e.ids) &&
					e.ids.length <= 200 &&
					e.ids.every(str) &&
					(e.projectId === undefined || str(e.projectId))
					? (m as unknown as ServerMessage)
					: null;
			if (e.type === "notification")
				return typeof e.unread === "number"
					? (m as unknown as ServerMessage)
					: null;
			if (
				(e.type === "task" ||
					e.type === "comments" ||
					e.type === "project" ||
					e.type === "subscription") &&
				!str(e.projectId)
			)
				return null;
			if (
				(e.type === "task" || e.type === "comments") &&
				!(str(e.taskId) && str(e.ref))
			)
				return null;
			return m as unknown as ServerMessage;
		}
		default:
			return null;
	}
}

export interface RealtimeClientOptions {
	url: string;
	onStatus(status: RealtimeStatus): void;
	onEvent(event: LiveEvent): void;
	/** The connection is back after a drop (or a failed first try): what happened meanwhile is unknown. */
	onResync(): void;
	/** The server ended the connection because the session or the access is gone: no retries. */
	onBye(reason: "session" | "access"): void;
	/** The server refused this tab (the person has too many open): it stays down until `retry`. */
	onLimit(): void;
	/**
	 * The server applied the `watch`: events flow from here on. `sentAt` is when that `watch` left;
	 * whatever was loaded before could have missed a change in between. Not called after a
	 * reconnection (`onResync` already asks for everything).
	 */
	onWatching(sentAt: number): void;
	/** Injected in tests. */
	socket?: (url: string) => WebSocket;
	random?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

/**
 * One WebSocket for the tab: `hello` makes it live, then `watch`, and every drop (anything but a
 * `bye` for `session`, `access` or `limit`) is retried after 1 s, 2 s, 4 s … up to 30 s, with some chance
 * added so many tabs do not come back together.
 */
export function createRealtimeClient(opts: RealtimeClientOptions) {
	const random = opts.random ?? Math.random;
	const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const clearTimer =
		opts.clearTimer ??
		((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
	const open = opts.socket ?? ((url) => new WebSocket(url));

	let socket: WebSocket | null = null;
	let timer: unknown = null;
	let attempts = 0;
	let workspaceId: string | null = null;
	let scopes: PresenceScope[] = [];
	let status: RealtimeStatus = "offline";
	let running = false;
	let resync = false;
	let watchSentAt = 0;
	/** The connection came back after a drop: `onResync` covers what `watching` would. */
	let covered = false;

	const set = (next: RealtimeStatus) => {
		if (next === status) return;
		status = next;
		opts.onStatus(next);
	};
	const send = (message: object) => {
		if (socket?.readyState === 1) socket.send(JSON.stringify(message));
	};
	const sendWatch = () => {
		if (workspaceId) {
			watchSentAt = Date.now();
			send({ kind: "watch", workspaceId });
		}
		if (scopes.length > 0) send({ kind: "here", scopes });
	};

	const wait = () => {
		const ceiling = Math.min(CAP_MS, BASE_MS * 2 ** attempts);
		attempts++;
		set("offline");
		timer = setTimer(connect, ceiling * (0.5 + random() / 2));
	};

	function connect() {
		timer = null;
		if (!running || !workspaceId) return;
		set("connecting");
		let ws: WebSocket;
		try {
			ws = open(opts.url);
		} catch {
			resync = true;
			wait();
			return;
		}
		socket = ws;
		const mine = () => socket === ws;
		ws.onopen = () => {
			if (mine()) sendWatch();
		};
		ws.onmessage = (e) => {
			if (!mine()) return;
			const m = parseMessage(e.data);
			if (!m) return;
			if (m.kind === "hello") {
				attempts = 0;
				set("live");
				covered = resync;
				if (resync) opts.onResync();
				resync = false;
			} else if (m.kind === "watching") {
				if (m.workspaceId !== workspaceId) return;
				if (!covered) opts.onWatching(watchSentAt);
				covered = false;
			} else if (m.kind === "event") opts.onEvent(m.event);
			else if (m.kind === "ping") send({ kind: "pong" });
			else if (m.kind === "bye") {
				if (m.reason === "access" || m.reason === "session") {
					running = false;
					resync = true;
					opts.onBye(m.reason);
				} else if (m.reason === "limit") {
					running = false;
					resync = true;
					opts.onLimit();
				}
			}
		};
		ws.onclose = () => {
			if (!mine()) return;
			socket = null;
			resync = true;
			if (running) wait();
			else set("offline");
		};
	}

	return {
		/** Opens the connection for a workspace (and keeps it open until `stop`). */
		start(id: string) {
			workspaceId = id;
			running = true;
			if (!socket && timer === null) connect();
		},
		/** Another workspace: the server replaces what this connection watches. */
		watch(id: string) {
			if (id === workspaceId) return;
			workspaceId = id;
			sendWatch();
		},
		/** What this tab is looking at (at most 4); sent again after every reconnection. */
		here(next: PresenceScope[]) {
			if (JSON.stringify(next) === JSON.stringify(scopes)) return;
			scopes = next;
			send({ kind: "here", scopes });
		},
		/** Tries now, instead of waiting for the next retry (also after a `bye` that ended them). */
		retry() {
			if (!workspaceId) return;
			running = true;
			if (timer !== null) clearTimer(timer);
			timer = null;
			attempts = 0;
			if (socket) {
				if (status === "live") return;
				const old = socket;
				socket = null;
				old.close();
			}
			connect();
		},
		stop() {
			running = false;
			if (timer !== null) clearTimer(timer);
			timer = null;
			const old = socket;
			socket = null;
			old?.close();
			set("offline");
		},
	};
}
export type RealtimeClient = ReturnType<typeof createRealtimeClient>;
