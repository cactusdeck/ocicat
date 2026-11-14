import type {
	ActorToken,
	Audience,
	Presence,
	PresenceChange,
	ResolvedScope,
} from "@cactusdeck/pulso-core";
import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";

/** At most one presence broadcast per scope in this time; a change inside it waits and goes out with the latest state. */
export const PRESENCE_COALESCE_MS = 500;
/** One person's `here` messages that change anything: at most this many per window, across all their tabs. */
export const HERE_MAX_PER_WINDOW = 30;
export const HERE_WINDOW_MS = 60_000;

export const scopeKey = (s: PresenceScope): string =>
	"projectId" in s ? `p:${s.projectId}` : `t:${s.taskId}`;

/** What the fan-out needs to know of a connection. */
export interface FanoutConn {
	userId: string;
	/** Set for a token connection: it reads only what the token allows. */
	token?: ActorToken | undefined;
	wantWorkspace: string | null;
	workspaceId: string | null;
	closed: boolean;
}

export interface PresenceFanoutDeps<C extends FanoutConn> {
	presence: Presence;
	audience: Pick<Audience, "canSee">;
	/** Where each scope someone is in lives; shared with the hub, which fills it. */
	scopeInfo: Map<string, ResolvedScope>;
	connections: () => Iterable<C>;
	/** Runs `job` in the connection's own queue (ordering with its other deliveries). */
	enqueue: (conn: C, job: () => Promise<void>) => void;
	/** Sends already-serialized text (one `JSON.stringify` per broadcast, not per connection). */
	sendText: (conn: C, text: string) => void;
	coalesceMs: number;
}

export interface PresenceFanout<C extends FanoutConn> {
	/** The presence event of a scope as of now. */
	eventOf(scope: PresenceScope): LiveEvent;
	/**
	 * Tells everyone who may read the scope's project that its people changed
	 * (coalesced per scope). `except` already has the snapshot of this very
	 * change; a change that had to wait goes to everybody, with the latest state.
	 */
	announce(scope: PresenceScope, except?: C): void;
	broadcast(changes: PresenceChange[]): void;
	/** Cancels the timers. */
	stop(): void;
}

/**
 * Presence announcements to the neighbours of a scope. The first change goes
 * out at once; changes during the next `coalesceMs` are folded into one
 * broadcast of the latest state, so one person flapping cannot fill the
 * queues of everybody else. Each broadcast is serialized once.
 */
export function createPresenceFanout<C extends FanoutConn>(
	deps: PresenceFanoutDeps<C>,
): PresenceFanout<C> {
	const { presence, audience, scopeInfo, coalesceMs } = deps;
	/** Scopes inside their quiet period; `true` = a change is waiting to go out. */
	const cooling = new Map<string, { scope: PresenceScope; dirty: boolean }>();
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const eventOf = (scope: PresenceScope): LiveEvent => ({
		type: "presence",
		scope,
		// The client schema drops a list over 200: send the most recent 200.
		people: presence
			.snapshot(scope)
			.slice(-200)
			.map((p) => ({ userId: p.userId, since: p.since })),
	});

	const flush = (scope: PresenceScope, except?: C): void => {
		const key = scopeKey(scope);
		const info = scopeInfo.get(key);
		if (!info) return;
		const event = eventOf(scope);
		if (event.type === "presence" && event.people.length === 0)
			scopeInfo.delete(key);
		const text = JSON.stringify({ kind: "event", event });
		for (const conn of deps.connections()) {
			if (conn === except || conn.wantWorkspace !== info.workspaceId) continue;
			deps.enqueue(conn, async () => {
				if (conn.workspaceId !== info.workspaceId) return;
				if (
					await audience.canSee(
						conn.userId,
						info.workspaceId,
						info.projectId,
						conn.token,
					)
				)
					deps.sendText(conn, text);
			});
		}
	};

	const cool = (key: string, scope: PresenceScope): void => {
		cooling.set(key, { scope, dirty: false });
		const timer = setTimeout(() => {
			timers.delete(timer);
			const state = cooling.get(key);
			cooling.delete(key);
			if (state?.dirty) {
				flush(scope);
				cool(key, scope);
			}
		}, coalesceMs);
		timer.unref();
		timers.add(timer);
	};

	const announce = (scope: PresenceScope, except?: C): void => {
		const key = scopeKey(scope);
		const state = cooling.get(key);
		if (state) {
			state.dirty = true;
			return;
		}
		flush(scope, except);
		if (coalesceMs > 0) cool(key, scope);
	};

	return {
		eventOf,
		announce,
		broadcast(changes) {
			for (const change of changes) if (change.changed) announce(change.scope);
		},
		stop() {
			for (const t of timers) clearTimeout(t);
			timers.clear();
			cooling.clear();
		},
	};
}

/** How many `here` messages that changed something one person may send per window, across all their tabs. */
export function createHereBudget(
	now: () => number,
	max: number,
	windowMs: number,
) {
	const stamps = new Map<string, number[]>();
	const live = (userId: string): number[] => {
		const t = now();
		const list = (stamps.get(userId) ?? []).filter((at) => t - at < windowMs);
		if (list.length > 0) stamps.set(userId, list);
		else stamps.delete(userId);
		return list;
	};
	return {
		available: (userId: string): boolean => live(userId).length < max,
		spend(userId: string): void {
			const list = live(userId);
			list.push(now());
			stamps.set(userId, list);
		},
		/** Milliseconds until a place frees up (0 when there is one). */
		waitMs(userId: string): number {
			const list = live(userId);
			const first = list[0];
			if (list.length < max || first === undefined) return 0;
			return Math.max(0, first + windowMs - now());
		},
	};
}
