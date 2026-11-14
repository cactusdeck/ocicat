import {
	type Audience,
	type Ctx,
	createAudience,
	createPresence,
	type EventBus,
	type Presence,
	type PresenceChange,
	type ResolvedScope,
	sessionValid,
} from "@cactusdeck/pulso-core";
import {
	type ByeReason,
	CLIENT_MESSAGES_PER_10S,
	ClientMessage,
	DEAD_AFTER_MS,
	HEARTBEAT_MS,
	type LiveEvent,
	type LiveEventItem,
	MAX_CLIENT_MESSAGE_BYTES,
	MAX_CONNECTIONS_PER_USER,
	MAX_OUTBOX_BYTES,
	PROTOCOL_VERSION,
	type PresenceScope,
	REVALIDATE_MS,
	type ServerMessage,
} from "@cactusdeck/pulso-shared";
import type { Link } from "./connection";

/**
 * Close codes the server uses (the `bye` reasons ride in the message before
 * the close; `overflow` has no `bye` because its queue is the thing that is
 * full).
 */
export const CLOSE = {
	/** `bye` session | access | limit */
	normal: 1000,
	/** `bye` shutdown */
	shutdown: 1001,
	/** unsupported data: a binary frame */
	binary: 1003,
	/** client message too big (> 4 KB) or too many (> 20 in 10 s) */
	policy: 1008,
	/** output queue over 256 KB: the client reconnects and asks for everything again */
	overflow: 1013,
	/** no pong within DEAD_AFTER_MS (application code) */
	dead: 4408,
} as const;

/** Per-connection jobs waiting for their turn; more than this means the database is far behind. */
const MAX_PENDING_JOBS = 1000;
const MESSAGE_WINDOW_MS = 10_000;

export interface Identity {
	userId: string;
	sessionId: string;
}

export interface HubOptions {
	/** Clock (default `ctx.now`). */
	now?: () => number;
	/** Repeating timer; returns its canceller. Default: `setInterval` (unref'd). Tests pass a no-op and call `heartbeat()`/`revalidate()`. */
	schedule?: (fn: () => void, ms: number) => () => void;
	heartbeatMs?: number;
	deadAfterMs?: number;
	revalidateMs?: number;
	/** How long a closing socket may take before it is dropped, for a full output queue. */
	overflowGraceMs?: number;
	/** The same, for every other close. */
	closeGraceMs?: number;
	/** Test seams: wrap the real audience / presence. */
	wrapAudience?: (real: Audience) => Audience;
	wrapPresence?: (real: Presence) => Presence;
}

export interface Hub {
	/** The `ctx.bus` implementation. */
	bus: EventBus;
	/** Registers an authenticated socket; sends `hello`. */
	open(link: Link, identity: Identity): ConnectionHandle;
	/** Pings everyone, closes the ones that stopped answering, expires presence. */
	heartbeat(): void;
	/** Re-reads every connection's session and access; closes the ones that lost it. */
	revalidate(): void;
	/** `bye` + close for all, resolving when every socket is closed (or dropped after the grace). */
	closeAll(reason: "shutdown"): Promise<void>;
	size(): number;
	info(connId: string):
		| {
				userId: string;
				workspaceId: string | null;
				outboxBytes: number;
				scopes: number;
		  }
		| undefined;
}

export interface ConnectionHandle {
	connId: string;
	/** A frame from the client. */
	message(data: Buffer, isBinary: boolean): void;
	/** The socket closed (idempotent). */
	closed(): void;
}

interface Conn {
	connId: string;
	userId: string;
	sessionId: string;
	link: Link;
	/** What the person asked to watch (set on arrival; the job that checks it follows). */
	wantWorkspace: string | null;
	/** What the person is cleared to watch; events are judged against this. */
	workspaceId: string | null;
	closed: boolean;
	lastPong: number;
	received: number[];
	tail: Promise<void>;
	pending: number;
}

const scopeKey = (s: PresenceScope): string =>
	"projectId" in s ? `p:${s.projectId}` : `t:${s.taskId}`;

/** Events after which who-may-read-what may have changed. */
type Published = Exclude<LiveEvent, { type: "presence" }>;

const changesAccess = (event: Published): boolean =>
	event.type === "members" ||
	(event.type === "project" &&
		(event.op === "access" ||
			event.op === "created" ||
			event.op === "archived" ||
			event.op === "unarchived"));

export function createHub(ctx: Ctx, options: HubOptions = {}): Hub {
	const now = options.now ?? ctx.now;
	const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
	const deadAfterMs = options.deadAfterMs ?? DEAD_AFTER_MS;
	const revalidateMs = options.revalidateMs ?? REVALIDATE_MS;
	const overflowGraceMs = options.overflowGraceMs ?? 1000;
	const closeGraceMs = options.closeGraceMs ?? 1000;
	const schedule =
		options.schedule ??
		((fn, ms) => {
			const timer = setInterval(fn, ms);
			timer.unref();
			return () => clearInterval(timer);
		});

	const realAudience = createAudience(ctx);
	const audience = options.wrapAudience
		? options.wrapAudience(realAudience)
		: realAudience;
	const realPresence = createPresence(now);
	const presence = options.wrapPresence
		? options.wrapPresence(realPresence)
		: realPresence;

	const conns = new Map<string, Conn>();
	const byUser = new Map<string, Conn[]>();
	/** Where each scope someone is in lives; Presence keeps only the scopes. */
	const scopeInfo = new Map<string, ResolvedScope>();

	const warn = (what: string, err: unknown) =>
		ctx.log.warn(
			`live ${what}: ${err instanceof Error ? err.message : String(err)}`,
		);

	// ---- sending and closing -------------------------------------------------

	const sendRaw = (conn: Conn, message: ServerMessage): void => {
		try {
			conn.link.send(JSON.stringify(message));
		} catch (err) {
			warn("send failed", err);
		}
	};

	/** Forgets a connection (idempotent): presence, per-person bookkeeping, audience cache. */
	const forgetConn = (conn: Conn): void => {
		conn.closed = true;
		if (!conns.delete(conn.connId)) return;
		const list = (byUser.get(conn.userId) ?? []).filter((c) => c !== conn);
		if (list.length > 0) byUser.set(conn.userId, list);
		else {
			byUser.delete(conn.userId);
			audience.forget(conn.userId);
		}
		broadcast(presence.leave(conn.connId));
	};

	const closeConn = (
		conn: Conn,
		code: number,
		reason: string,
		bye?: ByeReason,
		graceMs = closeGraceMs,
	): void => {
		if (conn.closed) return;
		if (bye) sendRaw(conn, { kind: "bye", reason: bye });
		forgetConn(conn);
		try {
			conn.link.close(code, reason);
		} catch (err) {
			warn("close failed", err);
		}
		// A peer that never answers the close handshake must not hold memory.
		const timer = setTimeout(() => conn.link.terminate(), graceMs);
		timer.unref();
		void conn.link.closed.then(() => clearTimeout(timer));
	};

	const overflow = (conn: Conn): void =>
		closeConn(conn, CLOSE.overflow, "overflow", undefined, overflowGraceMs);

	const send = (conn: Conn, message: ServerMessage): void => {
		if (conn.closed) return;
		const text = JSON.stringify(message);
		if (conn.link.outboxBytes() + text.length > MAX_OUTBOX_BYTES) {
			overflow(conn);
			return;
		}
		try {
			conn.link.send(text);
		} catch (err) {
			warn("send failed", err);
			closeConn(conn, CLOSE.overflow, "send failed");
		}
	};

	/** Serial queue per connection: everything that touches a connection's state waits its turn, and nothing it throws escapes. */
	const enqueue = (conn: Conn, job: () => Promise<void>): void => {
		if (conn.closed) return;
		if (conn.pending >= MAX_PENDING_JOBS) {
			overflow(conn);
			return;
		}
		conn.pending++;
		conn.tail = conn.tail
			.then(async () => {
				if (conn.closed) return;
				try {
					await job();
				} catch (err) {
					warn("delivery failed", err);
				}
			})
			.then(() => {
				conn.pending--;
			});
	};

	// ---- presence ------------------------------------------------------------

	const presenceEvent = (scope: PresenceScope): LiveEvent => ({
		type: "presence",
		scope,
		// The client schema drops a list over 200: send the most recent 200.
		people: presence
			.snapshot(scope)
			.slice(-200)
			.map((p) => ({ userId: p.userId, since: p.since })),
	});

	/** Tells everyone who may read the scope's project that its people changed. */
	const announcePresence = (scope: PresenceScope, except?: Conn): void => {
		const key = scopeKey(scope);
		const info = scopeInfo.get(key);
		if (!info) return;
		const event = presenceEvent(scope);
		if (event.type === "presence" && event.people.length === 0)
			scopeInfo.delete(key);
		for (const conn of conns.values()) {
			if (conn === except || conn.wantWorkspace !== info.workspaceId) continue;
			enqueue(conn, async () => {
				if (conn.workspaceId !== info.workspaceId) return;
				if (
					await audience.canSee(conn.userId, info.workspaceId, info.projectId)
				)
					send(conn, { kind: "event", event });
			});
		}
	};

	function broadcast(changes: PresenceChange[]): void {
		for (const change of changes)
			if (change.changed) announcePresence(change.scope);
	}

	/**
	 * Re-resolves where a person is looking after anything that can change what
	 * they read: scopes they no longer reach are taken out of presence (the
	 * connection stays).
	 */
	const reconcilePresence = async (
		userId: string,
		workspaceId: string,
	): Promise<void> => {
		const lost: PresenceScope[] = [];
		for (const scope of presence.scopesOf(userId)) {
			const known = scopeInfo.get(scopeKey(scope));
			if (known && known.workspaceId !== workspaceId) continue;
			const resolved = await audience.resolveScope(userId, workspaceId, scope);
			if (resolved) scopeInfo.set(scopeKey(scope), resolved);
			else lost.push(scope);
		}
		if (lost.length > 0) broadcast(presence.revoke(userId, lost));
	};

	// ---- access checks -------------------------------------------------------

	/** Whether the connection may stay; if not, says bye (session or access) and closes. */
	const stillAllowed = async (conn: Conn): Promise<boolean> => {
		const ok =
			conn.workspaceId === null
				? await sessionValid(ctx, conn.sessionId, conn.userId)
				: await audience.stillAllowed(
						conn.userId,
						conn.workspaceId,
						conn.sessionId,
					);
		if (ok) return true;
		const session = await sessionValid(ctx, conn.sessionId, conn.userId);
		closeConn(conn, CLOSE.normal, "revoked", session ? "access" : "session");
		return false;
	};

	// ---- delivery ------------------------------------------------------------

	const deliver = async (conn: Conn, item: LiveEventItem): Promise<void> => {
		const { event, to } = item;
		if (event.type === "presence") return;
		if (conn.workspaceId === null || conn.workspaceId !== event.workspaceId)
			return;
		if (to !== undefined) {
			if (to !== conn.userId) return;
			// A targeted event is the cue to look at this person again.
			audience.forget(conn.userId, conn.workspaceId);
			if (!(await stillAllowed(conn))) return;
			if (
				event.type !== "notification" &&
				event.type !== "members" &&
				!(await audience.canReceive(conn.userId, event))
			)
				return;
		} else {
			if (event.type === "notification") return;
			if (!(await audience.canReceive(conn.userId, event))) return;
		}
		send(conn, { kind: "event", event });
		if (to !== undefined && changesAccess(event))
			await reconcilePresence(conn.userId, event.workspaceId);
	};

	/**
	 * A public event that changes access can leave a person without a right they
	 * had, and they get no event of it: their presence still has to be checked.
	 */
	const afterAccessEvent = async (
		conn: Conn,
		event: Published,
	): Promise<void> => {
		if (conn.closed || !changesAccess(event)) return;
		if (conn.workspaceId !== event.workspaceId) return;
		await reconcilePresence(conn.userId, event.workspaceId);
	};

	const publish = (items: LiveEventItem[]): void => {
		// Synchronously, before any delivery is queued: later events are judged
		// with the cleared cache even while earlier deliveries still wait.
		for (const item of items) audience.observe(item.event);
		for (const item of items) {
			const { event, to } = item;
			if (event.type === "presence") continue;
			const published: Published = event;
			const targets =
				to !== undefined ? (byUser.get(to) ?? []) : [...conns.values()];
			for (const conn of targets) {
				if (conn.wantWorkspace !== event.workspaceId) continue;
				enqueue(conn, async () => {
					await deliver(conn, item);
					if (to === undefined) await afterAccessEvent(conn, published);
				});
			}
		}
	};

	// ---- client messages -----------------------------------------------------

	const onWatch = async (conn: Conn, workspaceId: string): Promise<void> => {
		const ok = await audience.stillAllowed(
			conn.userId,
			workspaceId,
			conn.sessionId,
		);
		if (!ok) {
			const session = await sessionValid(ctx, conn.sessionId, conn.userId);
			closeConn(conn, CLOSE.normal, "revoked", session ? "access" : "session");
			return;
		}
		if (conn.workspaceId !== null && conn.workspaceId !== workspaceId)
			broadcast(presence.leave(conn.connId));
		conn.workspaceId = workspaceId;
	};

	const onHere = async (conn: Conn, scopes: PresenceScope[]): Promise<void> => {
		const workspaceId = conn.workspaceId;
		if (workspaceId === null || conn.wantWorkspace !== workspaceId) return;
		const resolved: ResolvedScope[] = [];
		for (const scope of scopes) {
			const r = await audience.resolveScope(conn.userId, workspaceId, scope);
			if (r) resolved.push(r);
		}
		if (conn.closed) return;
		for (const r of resolved) scopeInfo.set(scopeKey(r.scope), r);
		const changes = presence.here(
			conn.connId,
			conn.userId,
			resolved.map((r) => r.scope),
		);
		for (const change of changes) {
			if (change.entered)
				send(conn, { kind: "event", event: presenceEvent(change.scope) });
			if (change.changed)
				announcePresence(change.scope, change.entered ? conn : undefined);
		}
	};

	const onMessage = (conn: Conn, data: Buffer, isBinary: boolean): void => {
		if (conn.closed) return;
		if (isBinary) {
			closeConn(conn, CLOSE.binary, "binary");
			return;
		}
		const t = now();
		conn.received = conn.received.filter((at) => t - at < MESSAGE_WINDOW_MS);
		if (conn.received.length >= CLIENT_MESSAGES_PER_10S) {
			closeConn(conn, CLOSE.policy, "rate");
			return;
		}
		conn.received.push(t);
		if (data.byteLength > MAX_CLIENT_MESSAGE_BYTES) {
			closeConn(conn, CLOSE.policy, "size");
			return;
		}
		let parsed: ReturnType<typeof ClientMessage.safeParse>;
		try {
			parsed = ClientMessage.safeParse(JSON.parse(data.toString("utf8")));
		} catch {
			return; // not JSON: ignored, like any message the server does not know
		}
		if (!parsed.success) return;
		const message = parsed.data;
		switch (message.kind) {
			case "pong":
				conn.lastPong = t;
				presence.touch(conn.connId);
				return;
			case "watch": {
				conn.wantWorkspace = message.workspaceId;
				const workspaceId = message.workspaceId;
				enqueue(conn, () => onWatch(conn, workspaceId));
				return;
			}
			case "here": {
				const scopes = message.scopes;
				enqueue(conn, () => onHere(conn, scopes));
				return;
			}
		}
	};

	// ---- timers --------------------------------------------------------------

	const heartbeat = (): void => {
		const t = now();
		for (const conn of [...conns.values()]) {
			if (t - conn.lastPong >= deadAfterMs)
				closeConn(conn, CLOSE.dead, "timeout");
			else send(conn, { kind: "ping" });
		}
		broadcast(presence.sweep());
		audience.sweep();
	};

	const revalidate = (): void => {
		for (const conn of conns.values())
			enqueue(conn, async () => {
				if (conn.workspaceId !== null)
					audience.forget(conn.userId, conn.workspaceId);
				if (!(await stillAllowed(conn))) return;
				if (conn.workspaceId !== null)
					await reconcilePresence(conn.userId, conn.workspaceId);
			});
	};

	const cancelers = [
		schedule(heartbeat, heartbeatMs),
		schedule(revalidate, revalidateMs),
	];

	return {
		bus: { publish },
		heartbeat,
		revalidate,
		size: () => conns.size,
		info(connId) {
			const conn = conns.get(connId);
			if (!conn) return undefined;
			return {
				userId: conn.userId,
				workspaceId: conn.workspaceId,
				outboxBytes: conn.link.outboxBytes(),
				scopes: presence.scopesOf(conn.userId).length,
			};
		},
		open(link, identity) {
			for (;;) {
				const list = byUser.get(identity.userId) ?? [];
				const oldest = list[0];
				if (list.length < MAX_CONNECTIONS_PER_USER || !oldest) break;
				closeConn(oldest, CLOSE.normal, "limit", "limit");
			}
			const conn: Conn = {
				connId: ctx.newId(),
				userId: identity.userId,
				sessionId: identity.sessionId,
				link,
				wantWorkspace: null,
				workspaceId: null,
				closed: false,
				lastPong: now(),
				received: [],
				tail: Promise.resolve(),
				pending: 0,
			};
			conns.set(conn.connId, conn);
			byUser.set(identity.userId, [
				...(byUser.get(identity.userId) ?? []),
				conn,
			]);
			sendRaw(conn, {
				kind: "hello",
				protocol: PROTOCOL_VERSION,
				connId: conn.connId,
				serverTime: now(),
			});
			return {
				connId: conn.connId,
				message: (data, isBinary) => onMessage(conn, data, isBinary),
				closed: () => forgetConn(conn),
			};
		},
		async closeAll() {
			for (const cancel of cancelers.splice(0)) cancel();
			const all = [...conns.values()];
			for (const conn of all)
				closeConn(conn, CLOSE.shutdown, "shutdown", "shutdown");
			await Promise.all(all.map((conn) => conn.link.closed));
		},
	};
}
