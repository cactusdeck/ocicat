import {
	type ActorToken,
	type Audience,
	type Ctx,
	createAudience,
	createPresence,
	type EventBus,
	type Presence,
	type ResolvedScope,
	sessionValid,
	tokenStillValid,
} from "@ocicat/core";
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
	thrownMessage,
} from "@ocicat/shared";
import type { Link } from "./connection";
import {
	createHereBudget,
	createPresenceFanout,
	HERE_MAX_PER_WINDOW,
	HERE_WINDOW_MS,
	PRESENCE_COALESCE_MS,
	scopeKey,
} from "./presenceFanout";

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

/**
 * A cookie session (`sessionId`) or a Bearer token (`token`, no session):
 * exactly one. A token connection keeps the hash of the secret it opened
 * with: once the secret changes (an OAuth refresh rotates it on the same
 * token), the connection goes.
 */
export type Identity =
	| { userId: string; sessionId: string; token?: undefined }
	| {
			userId: string;
			sessionId?: undefined;
			token: ActorToken;
			tokenHash: string;
	  };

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
	/** Presence broadcasts per scope at most once in this time (default 500). */
	presenceCoalesceMs?: number;
	/** One person's `here` changes per window across their tabs (default 30 per minute). */
	hereMaxPerWindow?: number;
	hereWindowMs?: number;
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
	/** Set for a cookie connection. */
	sessionId: string | null;
	/** Set for a token connection: what it may read is narrowed by it. */
	token: ActorToken | undefined;
	/** The hash of the token secret the connection opened with. */
	tokenHash: string | undefined;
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
	/** The latest `here` held back by the person's budget; applied when it frees up. */
	deferredHere: PresenceScope[] | null;
}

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
		ctx.log.warn(`live ${what}: ${thrownMessage(err)}`);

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
		fanout.broadcast(presence.leave(conn.connId));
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

	const send = (conn: Conn, message: ServerMessage): void =>
		sendText(conn, JSON.stringify(message));

	const sendText = (conn: Conn, text: string): void => {
		if (conn.closed) return;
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
			// Whatever got past that catch must not stop the queue, nor `pending` from going down.
			.catch(() => {})
			.then(() => {
				conn.pending--;
			});
	};

	// ---- presence ------------------------------------------------------------

	const fanout = createPresenceFanout<Conn>({
		presence,
		audience,
		scopeInfo,
		connections: () => conns.values(),
		enqueue,
		sendText,
		coalesceMs: options.presenceCoalesceMs ?? PRESENCE_COALESCE_MS,
	});
	const hereBudget = createHereBudget(
		now,
		options.hereMaxPerWindow ?? HERE_MAX_PER_WINDOW,
		options.hereWindowMs ?? HERE_WINDOW_MS,
	);
	/** One timer per person while some of their `here` waits for budget. */
	const deferTimers = new Map<string, ReturnType<typeof setTimeout>>();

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
		if (lost.length > 0) fanout.broadcast(presence.revoke(userId, lost));
	};

	// ---- access checks -------------------------------------------------------

	/** Why a connection that failed its check has to go: its token, its session or its access. */
	const lostBecause = async (conn: Conn): Promise<ByeReason> => {
		if (conn.token)
			return (await tokenStillValid(
				ctx,
				conn.token.id,
				conn.userId,
				conn.tokenHash,
			))
				? "access"
				: "token";
		return conn.sessionId !== null &&
			(await sessionValid(ctx, conn.sessionId, conn.userId))
			? "access"
			: "session";
	};

	/** The connection's own check against what it may watch: a token is judged with its scope, never as its person. */
	const allowedIn = (conn: Conn, workspaceId: string): Promise<boolean> =>
		audience.stillAllowed(
			conn.userId,
			workspaceId,
			conn.sessionId,
			conn.token,
			conn.tokenHash,
		);

	/** Whether the connection may stay; if not, says bye (token, session or access) and closes. */
	const stillAllowed = async (conn: Conn): Promise<boolean> => {
		const workspaceId = conn.workspaceId ?? conn.token?.workspaceId ?? null;
		const ok =
			workspaceId === null
				? conn.sessionId !== null &&
					(await sessionValid(ctx, conn.sessionId, conn.userId))
				: await allowedIn(conn, workspaceId);
		if (ok) return true;
		closeConn(conn, CLOSE.normal, "revoked", await lostBecause(conn));
		return false;
	};

	// ---- delivery ------------------------------------------------------------

	const deliver = async (conn: Conn, item: LiveEventItem): Promise<void> => {
		const { event, to } = item;
		if (event.type === "presence") return;
		// A token connection that has not asked to watch anything yet still goes
		// when its token is revoked (the targeted `members` event).
		if (
			conn.workspaceId === null &&
			to === conn.userId &&
			event.type === "members" &&
			conn.token?.workspaceId === event.workspaceId
		) {
			audience.forget(conn.userId, event.workspaceId);
			await stillAllowed(conn);
			return;
		}
		if (conn.workspaceId === null || conn.workspaceId !== event.workspaceId)
			return;
		if (to !== undefined) {
			if (to !== conn.userId) return;
			// A targeted event is the cue to look at this person again.
			audience.forget(conn.userId, conn.workspaceId);
			if (!(await stillAllowed(conn))) return;
			// The unread count covers every project the person can read: a token
			// limited to some projects is not told it (it asks the API, which
			// counts only its projects).
			if (event.type === "notification" && conn.token?.projectIds != null)
				return;
			if (
				event.type !== "notification" &&
				event.type !== "members" &&
				!(await audience.canReceive(conn.userId, event, conn.token))
			)
				return;
		} else {
			if (event.type === "notification") return;
			if (!(await audience.canReceive(conn.userId, event, conn.token))) return;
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
				const unwatched =
					to !== undefined &&
					conn.wantWorkspace === null &&
					conn.token?.workspaceId === event.workspaceId;
				if (conn.wantWorkspace !== event.workspaceId && !unwatched) continue;
				enqueue(conn, async () => {
					await deliver(conn, item);
					if (to === undefined) await afterAccessEvent(conn, published);
				});
			}
		}
	};

	// ---- client messages -----------------------------------------------------

	const onWatch = async (conn: Conn, workspaceId: string): Promise<void> => {
		if (!(await allowedIn(conn, workspaceId))) {
			closeConn(conn, CLOSE.normal, "revoked", await lostBecause(conn));
			return;
		}
		if (conn.workspaceId !== null && conn.workspaceId !== workspaceId)
			fanout.broadcast(presence.leave(conn.connId));
		conn.workspaceId = workspaceId;
		// Events flow from here on: the client asks for whatever it missed before this.
		send(conn, { kind: "watching", workspaceId });
	};

	/** Applies, when the person's budget allows, the latest `here` that had to wait. */
	const retryDeferred = (userId: string): void => {
		deferTimers.delete(userId);
		for (const conn of byUser.get(userId) ?? []) {
			const scopes = conn.deferredHere;
			if (!scopes) continue;
			conn.deferredHere = null;
			enqueue(conn, () => onHere(conn, scopes));
		}
	};

	const deferHere = (conn: Conn, scopes: PresenceScope[]): void => {
		conn.deferredHere = scopes;
		if (deferTimers.has(conn.userId)) return;
		const timer = setTimeout(
			() => retryDeferred(conn.userId),
			Math.max(20, hereBudget.waitMs(conn.userId)),
		);
		timer.unref();
		deferTimers.set(conn.userId, timer);
	};

	const onHere = async (conn: Conn, scopes: PresenceScope[]): Promise<void> => {
		const workspaceId = conn.workspaceId;
		if (workspaceId === null || conn.wantWorkspace !== workspaceId) return;
		if (!hereBudget.available(conn.userId)) {
			deferHere(conn, scopes);
			return;
		}
		conn.deferredHere = null;
		const resolved: ResolvedScope[] = [];
		for (const scope of scopes) {
			const r = await audience.resolveScope(
				conn.userId,
				workspaceId,
				scope,
				conn.token,
			);
			if (r) resolved.push(r);
		}
		if (conn.closed) return;
		for (const r of resolved) scopeInfo.set(scopeKey(r.scope), r);
		const changes = presence.here(
			conn.connId,
			conn.userId,
			resolved.map((r) => r.scope),
		);
		if (changes.length > 0) hereBudget.spend(conn.userId);
		for (const change of changes) {
			if (change.entered)
				send(conn, { kind: "event", event: fanout.eventOf(change.scope) });
			if (change.changed)
				fanout.announce(change.scope, change.entered ? conn : undefined);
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
		fanout.broadcast(presence.sweep());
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
			const conn: Conn = {
				connId: ctx.newId(),
				userId: identity.userId,
				sessionId: identity.sessionId ?? null,
				token: identity.token,
				tokenHash: identity.token ? identity.tokenHash : undefined,
				link,
				wantWorkspace: null,
				workspaceId: null,
				closed: false,
				lastPong: now(),
				received: [],
				tail: Promise.resolve(),
				pending: 0,
				deferredHere: null,
			};
			// The newest one is refused: evicting an older one would make them take
			// each other's place forever (each reconnects and evicts the next).
			// A person has two pools of MAX_CONNECTIONS_PER_USER: their browser tabs,
			// and all their token connections together (whatever the number of
			// tokens), so a busy agent never pushes out the person's browser and
			// fifty tokens do not mean five hundred sockets.
			const sameKind = (byUser.get(identity.userId) ?? []).filter(
				(c) => !!c.token === !!identity.token,
			);
			if (sameKind.length >= MAX_CONNECTIONS_PER_USER) {
				closeConn(conn, CLOSE.normal, "limit", "limit");
				return { connId: conn.connId, message: () => {}, closed: () => {} };
			}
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
			fanout.stop();
			for (const t of deferTimers.values()) clearTimeout(t);
			deferTimers.clear();
			const all = [...conns.values()];
			for (const conn of all)
				closeConn(conn, CLOSE.shutdown, "shutdown", "shutdown");
			await Promise.all(all.map((conn) => conn.link.closed));
		},
	};
}
