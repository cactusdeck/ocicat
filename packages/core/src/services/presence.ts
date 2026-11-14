import {
	MAX_PRESENCE_SCOPES,
	PRESENCE_TTL_MS,
	type PresenceScope,
} from "@cactusdeck/pulso-shared";

/** The server-to-client schema caps `people` at this many. */
export const MAX_PRESENCE_PEOPLE = 200;

/**
 * One scope touched by a call. `changed`: the set of people in the scope is
 * different now (broadcast a new snapshot to whoever may read it).
 * `entered`: this connection just entered the scope (send it a snapshot of its
 * own, even when `changed` is false because another tab of the same person was
 * already there).
 */
export interface PresenceChange {
	scope: PresenceScope;
	changed: boolean;
	entered: boolean;
}

export interface PresencePerson {
	userId: string;
	since: number;
}

export interface Presence {
	/**
	 * Replaces the scopes this connection is looking at (repeated scopes are
	 * collapsed, at most MAX_PRESENCE_SCOPES distinct kept) and renews its
	 * expiry. An identical repeat returns [].
	 */
	here(
		connId: string,
		userId: string,
		scopes: PresenceScope[],
	): PresenceChange[];
	/** Renews the expiry of a connection (a pong). */
	touch(connId: string): void;
	leave(connId: string): PresenceChange[];
	/** Drops connections not renewed within PRESENCE_TTL_MS. The hub calls it on its own timer. */
	sweep(): PresenceChange[];
	/**
	 * Takes `userId` out of `scopes` (all of them when omitted) on every tab,
	 * e.g. after losing access. The connections stay; a later `here` can re-add.
	 */
	revoke(userId: string, scopes?: PresenceScope[]): PresenceChange[];
	scopesOf(userId: string): PresenceScope[];
	/** At most the 200 most recent people (by `since`), oldest first; a person with several tabs counts once. */
	snapshot(scope: PresenceScope): PresencePerson[];
	size(): { connections: number; scopes: number };
}

const keyOf = (s: PresenceScope): string =>
	"projectId" in s ? `p:${s.projectId}` : `t:${s.taskId}`;

interface Conn {
	userId: string;
	scopes: Map<string, PresenceScope>;
	expiresAt: number;
}
interface Entry {
	scope: PresenceScope;
	/** userId -> when the person entered and with which connections. */
	people: Map<string, { since: number; conns: Set<string> }>;
}

export function createPresence(now: () => number): Presence {
	const conns = new Map<string, Conn>();
	const scopes = new Map<string, Entry>();

	const add = (connId: string, userId: string, scope: PresenceScope) => {
		const k = keyOf(scope);
		let entry = scopes.get(k);
		if (!entry) {
			entry = { scope, people: new Map() };
			scopes.set(k, entry);
		}
		const person = entry.people.get(userId);
		if (person) {
			person.conns.add(connId);
			return false;
		}
		entry.people.set(userId, { since: now(), conns: new Set([connId]) });
		return true;
	};

	/** Removes the connection from the scope; true when the person is gone from it. */
	const remove = (connId: string, userId: string, k: string): boolean => {
		const entry = scopes.get(k);
		const person = entry?.people.get(userId);
		if (!entry || !person) return false;
		person.conns.delete(connId);
		if (person.conns.size > 0) return false;
		entry.people.delete(userId);
		if (entry.people.size === 0) scopes.delete(k);
		return true;
	};

	const drop = (connId: string): PresenceChange[] => {
		const conn = conns.get(connId);
		if (!conn) return [];
		conns.delete(connId);
		const out: PresenceChange[] = [];
		for (const [k, scope] of conn.scopes)
			if (remove(connId, conn.userId, k))
				out.push({ scope, changed: true, entered: false });
		return out;
	};

	return {
		here(connId, userId, wanted) {
			const next = new Map<string, PresenceScope>();
			for (const s of wanted) {
				if (next.size >= MAX_PRESENCE_SCOPES) break;
				const k = keyOf(s);
				if (!next.has(k)) next.set(k, s);
			}
			let conn = conns.get(connId);
			// A connection id never changes owner: a different person starts clean.
			if (conn && conn.userId !== userId) {
				drop(connId);
				conn = undefined;
			}
			if (!conn) {
				conn = { userId, scopes: new Map(), expiresAt: 0 };
				conns.set(connId, conn);
			}
			conn.expiresAt = now() + PRESENCE_TTL_MS;
			const out: PresenceChange[] = [];
			for (const [k, scope] of conn.scopes) {
				if (next.has(k)) continue;
				if (remove(connId, userId, k))
					out.push({ scope, changed: true, entered: false });
			}
			for (const [k, scope] of next) {
				if (conn.scopes.has(k)) continue;
				out.push({ scope, changed: add(connId, userId, scope), entered: true });
			}
			conn.scopes = next;
			return out;
		},
		touch(connId) {
			const conn = conns.get(connId);
			if (conn) conn.expiresAt = now() + PRESENCE_TTL_MS;
		},
		leave: drop,
		sweep() {
			const t = now();
			const out: PresenceChange[] = [];
			for (const [id, conn] of [...conns])
				if (conn.expiresAt <= t) out.push(...drop(id));
			return out;
		},
		revoke(userId, only) {
			const filter = only ? new Set(only.map(keyOf)) : null;
			const out = new Map<string, PresenceChange>();
			for (const [connId, conn] of conns) {
				if (conn.userId !== userId) continue;
				for (const [k, scope] of [...conn.scopes]) {
					if (filter && !filter.has(k)) continue;
					conn.scopes.delete(k);
					if (remove(connId, userId, k))
						out.set(k, { scope, changed: true, entered: false });
				}
			}
			return [...out.values()];
		},
		scopesOf(userId) {
			const out = new Map<string, PresenceScope>();
			for (const conn of conns.values())
				if (conn.userId === userId)
					for (const [k, s] of conn.scopes) out.set(k, s);
			return [...out.values()];
		},
		snapshot(scope) {
			const entry = scopes.get(keyOf(scope));
			if (!entry) return [];
			return [...entry.people]
				.map(([userId, p]) => ({ userId, since: p.since }))
				.sort((a, b) => b.since - a.since || (a.userId < b.userId ? -1 : 1))
				.slice(0, MAX_PRESENCE_PEOPLE)
				.reverse();
		},
		size: () => ({ connections: conns.size, scopes: scopes.size }),
	};
}
