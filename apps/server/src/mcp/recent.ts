/**
 * "Probar conexión": the MCP sessions a person opened recently, kept in memory
 * only (nothing is stored; a restart empties the list, and the next call fills
 * it again). Bounded on every axis: people, sessions per person, tools per
 * session and age. It records client names and tool names, never arguments or
 * results.
 */

export const MAX_RECENT_SESSIONS = 10;
export const MAX_RECENT_TOOLS = 30;
export const MAX_RECENT_PEOPLE = 500;
export const RECENT_MAX_AGE_MS = 24 * 3_600_000;
/** One announcement per person and workspace at most this often; the last change is never dropped. */
export const ANNOUNCE_EVERY_MS = 1_000;

export interface RecentSession {
	/** The session's `agentSessionId` (also what the history shows). */
	id: string;
	clientName: string | null;
	startedAt: number;
	/** `null` until the first tool call: `initialize` alone is not a call. */
	lastCallAt: number | null;
	/** Distinct tool names, in order of first use. */
	tools: string[];
}

export interface RecentSessions {
	started(
		userId: string,
		workspaceId: string,
		id: string,
		clientName: string | null,
	): void;
	called(userId: string, workspaceId: string, id: string, tool: string): void;
	/** Newest activity first. */
	list(userId: string, workspaceId: string): RecentSession[];
	/** How many announcement marks it keeps (for tests: they must not pile up). */
	bookkeeping(): number;
}

export interface RecentOptions {
	now: () => number;
	/** Tells the live channel that this person's list changed (ids and instant only). */
	onChange?: (userId: string, workspaceId: string, at: number) => void;
	maxPeople?: number;
}

interface Entry extends RecentSession {
	workspaceId: string;
	activityAt: number;
}

export function createRecentSessions(opts: RecentOptions): RecentSessions {
	const people = new Map<string, Entry[]>();
	const maxPeople = opts.maxPeople ?? MAX_RECENT_PEOPLE;
	const lastAnnounce = new Map<string, number>();
	const waiting = new Map<string, ReturnType<typeof setTimeout>>();

	function prune(userId: string): Entry[] {
		const t = opts.now();
		const kept = (people.get(userId) ?? []).filter(
			(e) => t - e.activityAt <= RECENT_MAX_AGE_MS,
		);
		if (kept.length === 0) people.delete(userId);
		else people.set(userId, kept);
		return kept;
	}

	function announce(userId: string, workspaceId: string): void {
		if (!opts.onChange) return;
		const key = `${userId}\0${workspaceId}`;
		const fire = () => {
			const t = opts.now();
			lastAnnounce.set(key, t);
			// A mark older than the interval limits nothing: drop it.
			for (const [k, at] of lastAnnounce)
				if (t - at >= ANNOUNCE_EVERY_MS) lastAnnounce.delete(k);
			opts.onChange?.(userId, workspaceId, opts.now());
		};
		const since =
			opts.now() - (lastAnnounce.get(key) ?? Number.NEGATIVE_INFINITY);
		if (since >= ANNOUNCE_EVERY_MS) {
			fire();
			return;
		}
		if (waiting.has(key)) return;
		const timer = setTimeout(() => {
			waiting.delete(key);
			fire();
		}, ANNOUNCE_EVERY_MS - since);
		timer.unref();
		waiting.set(key, timer);
	}

	function entryFor(userId: string, workspaceId: string, id: string): Entry {
		const mine = prune(userId);
		const found = mine.find(
			(e) => e.id === id && e.workspaceId === workspaceId,
		);
		if (found) return found;
		const t = opts.now();
		const entry: Entry = {
			id,
			workspaceId,
			clientName: null,
			startedAt: t,
			lastCallAt: null,
			tools: [],
			activityAt: t,
		};
		mine.push(entry);
		if (mine.length > MAX_RECENT_SESSIONS) {
			mine.sort((a, b) => b.activityAt - a.activityAt);
			mine.length = MAX_RECENT_SESSIONS;
		}
		people.set(userId, mine);
		if (people.size > maxPeople) {
			let oldest: string | null = null;
			let oldestAt = Number.POSITIVE_INFINITY;
			for (const [u, entries] of people) {
				if (u === userId) continue;
				const at = Math.max(...entries.map((e) => e.activityAt));
				if (at < oldestAt) {
					oldest = u;
					oldestAt = at;
				}
			}
			if (oldest !== null) people.delete(oldest);
		}
		return entry;
	}

	return {
		started(userId, workspaceId, id, clientName) {
			const e = entryFor(userId, workspaceId, id);
			if (clientName !== null) e.clientName = clientName;
			announce(userId, workspaceId);
		},
		called(userId, workspaceId, id, tool) {
			const e = entryFor(userId, workspaceId, id);
			const t = opts.now();
			e.lastCallAt = t;
			e.activityAt = t;
			if (!e.tools.includes(tool) && e.tools.length < MAX_RECENT_TOOLS)
				e.tools.push(tool);
			announce(userId, workspaceId);
		},
		bookkeeping: () => lastAnnounce.size,
		list(userId, workspaceId) {
			return prune(userId)
				.filter((e) => e.workspaceId === workspaceId)
				.sort(
					(a, b) => b.activityAt - a.activityAt || b.startedAt - a.startedAt,
				)
				.map(({ id, clientName, startedAt, lastCallAt, tools }) => ({
					id,
					clientName,
					startedAt,
					lastCallAt,
					tools: [...tools],
				}));
		},
	};
}
