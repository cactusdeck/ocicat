import { createHmac, randomBytes } from "node:crypto";
import { OcicatError } from "@ocicat/shared";

/** `rate_limited`, retry in `ms` (at least a second). */
function rateLimited(ms: number): OcicatError {
	return new OcicatError(
		"rate_limited",
		{
			es: "Demasiados intentos. Vuelve a intentarlo en unos minutos.",
			en: "Too many attempts. Try again in a few minutes.",
		},
		{ retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)) },
	);
}

export type RateLimiter = {
	/**
	 * Counts a hit for `key`; throws `rate_limited` once the window's limit is
	 * spent. `group` (else `groupOf(key)`) is the network a new window belongs
	 * to. Returns false when the key was let through without being counted
	 * (`whenFull: "admit"`).
	 */
	hit(key: string, group?: string): boolean;
	/** Forgets `key` (e.g. after a successful login). */
	clear(key: string): void;
	/** Takes back one hit of `key`'s live window (a counted attempt that turned out fine). */
	forgive(key: string): void;
	/** Number of tracked keys (expired ones are swept lazily). */
	size(): number;
};

/**
 * What a limiter does with a key it cannot track. `refuse`: it is limited
 * (`rate_limited`) until a window expires, so a network cannot make room for
 * new keys by dropping its own live counters (attempt counters). `admit`: it
 * passes without being counted (a fair share of load, or a counter that
 * others still bound).
 */
export type WhenFull = "refuse" | "admit";

/** Keys one network may hold in one limiter, by default. */
export const MAX_KEYS_PER_GROUP = 1000;

/**
 * Fixed-window, in-memory limiter (single process; the data resets on restart).
 * Expired windows are swept on every hit, oldest first, so the map holds only
 * keys seen within the last window. Memory is bounded by `maxKeys`.
 *
 * With networks (`groupOf`, or the `group` given to `hit`), one network holds
 * at most `maxPerGroup` live windows; a new key past that gets `whenFull`, and
 * only that network is affected. So no single network can fill the map, and
 * none alone can make room by dropping its own counters. If many networks
 * fill it together, a new key never gets `whenFull`: the network holding the
 * most windows gives up its oldest one, so a network with few keys keeps its
 * counters and is never locked out. Those evicted windows are live counters:
 * whoever controls enough networks to fill the map can drop counters of its
 * own networks this way. Use it for counters keyed by the address that is
 * counted, which other limits bound, and `createSlotLimiter` for a counter
 * that must never be dropped. Without networks, a full map gives every new
 * key `whenFull` (keep that for keys that cannot be multiplied, such as user
 * or token ids).
 */
export function createRateLimiter(options: {
	limit: number;
	windowMs: number;
	/** Hard cap on tracked keys (default 50,000); expired windows make room first. */
	maxKeys?: number;
	/** What a key gets when it cannot be tracked (default `refuse`). */
	whenFull?: WhenFull;
	/** The network a key belongs to, when `hit` is not told. */
	groupOf?: (key: string) => string;
	/** Live windows one network may hold (default MAX_KEYS_PER_GROUP). */
	maxPerGroup?: number;
	now?: () => number;
}): RateLimiter {
	const now = options.now ?? Date.now;
	type Window = { start: number; count: number; group: string | undefined };
	const windows = new Map<string, Window>();
	/** Each network's windows, oldest first. */
	const groups = new Map<string, Map<string, Window>>();
	/** Networks by how many windows they hold, to find the largest at once. */
	const bySize = new Map<number, Set<string>>();
	let largest = 0;
	const maxKeys = options.maxKeys ?? 50_000;
	const maxPerGroup = options.maxPerGroup ?? MAX_KEYS_PER_GROUP;

	function resize(group: string, from: number, to: number): void {
		if (from > 0) {
			const set = bySize.get(from);
			set?.delete(group);
			if (set?.size === 0) bySize.delete(from);
		}
		if (to > 0) {
			let set = bySize.get(to);
			if (!set) {
				set = new Set();
				bySize.set(to, set);
			}
			set.add(group);
		}
		if (to > largest) largest = to;
		while (largest > 0 && !bySize.has(largest)) largest--;
	}

	function remove(key: string): void {
		const w = windows.get(key);
		if (!w) return;
		windows.delete(key);
		if (w.group === undefined) return;
		const held = groups.get(w.group);
		if (!held) return;
		const before = held.size;
		held.delete(key);
		if (held.size === 0) groups.delete(w.group);
		resize(w.group, before, held.size);
	}

	function add(key: string, w: Window): void {
		windows.set(key, w);
		if (w.group === undefined) return;
		let held = groups.get(w.group);
		if (!held) {
			held = new Map();
			groups.set(w.group, held);
		}
		held.set(key, w);
		resize(w.group, held.size - 1, held.size);
	}

	/**
	 * Drops expired windows. Map order is insertion order, which is start order
	 * (a window is only ever added with the current time), so it stops at the
	 * first live one: it costs what it removes, never the live windows.
	 */
	function sweep(t: number): void {
		for (const [k, w] of windows) {
			if (t - w.start < options.windowMs) break;
			remove(k);
		}
	}

	function live(key: string, t: number) {
		const w = windows.get(key);
		if (w && t - w.start >= options.windowMs) {
			remove(key);
			return undefined;
		}
		return w;
	}

	const limited = (start: number, t: number) =>
		rateLimited(start + options.windowMs - t);

	/** The oldest window of the network holding the most, or undefined. */
	function crowded(): [string, Window] | undefined {
		const group = bySize.get(largest)?.values().next().value;
		if (group === undefined) return undefined;
		return groups.get(group)?.entries().next().value;
	}

	function hit(key: string, given?: string): boolean {
		const t = now();
		sweep(t);
		const w = live(key, t);
		if (w && w.count >= options.limit) throw limited(w.start, t);
		if (w) {
			w.count += 1;
			return true;
		}
		const group = given ?? options.groupOf?.(key);
		if (group !== undefined) {
			const held = groups.get(group);
			if (held && held.size >= maxPerGroup) {
				// A network's windows are in start order: drop its expired ones first.
				for (const [k, hw] of held) {
					if (t - hw.start < options.windowMs) break;
					remove(k);
				}
				const first = held.values().next().value;
				if (held.size >= maxPerGroup) {
					if (options.whenFull === "admit") return false;
					throw limited(first?.start ?? t, t);
				}
			}
		}
		if (windows.size >= maxKeys) {
			sweep(t);
			if (windows.size >= maxKeys) {
				const victim = group === undefined ? undefined : crowded();
				if (victim) remove(victim[0]);
				else {
					if (options.whenFull === "admit") return false;
					// Map order is insertion order: the first window is the next to expire.
					const oldest = windows.values().next();
					throw limited(oldest.done ? t : oldest.value.start, t);
				}
			}
		}
		add(key, { start: t, count: 1, group });
		return true;
	}

	return {
		hit,
		clear(key) {
			remove(key);
		},
		forgive(key) {
			const w = live(key, now());
			if (w && w.count > 0) w.count -= 1;
		},
		size: () => windows.size,
	};
}

/**
 * Fixed-window counters in a fixed table of `slots`, for keys a stranger can
 * multiply but whose counters must never be dropped (failed sign-ins per
 * account). A key's slot is an HMAC of the key under a secret drawn at random
 * for each limiter, so the table never grows and nothing is ever evicted: no
 * amount of other keys resets a live counter. Keys that land in the same slot
 * share its counter, which only makes the limit stricter for them; the secret
 * never leaves the process (and changes on restart), so nobody can choose keys
 * that share a slot with a given one. Memory: 12 bytes per slot.
 */
export type SlotLimiter = {
	/** Counts a hit for `key`; throws `rate_limited` once its slot's limit is spent. */
	hit(key: string): void;
	/** Takes back one hit from `key`'s slot, while its window lasts. */
	forgive(key: string): void;
};

export function createSlotLimiter(options: {
	limit: number;
	windowMs: number;
	/** Number of counters (default 65,536). */
	slots?: number;
	now?: () => number;
}): SlotLimiter {
	const now = options.now ?? Date.now;
	const slots = options.slots ?? 65_536;
	const secret = randomBytes(32);
	const starts = new Float64Array(slots).fill(Number.NEGATIVE_INFINITY);
	const counts = new Uint32Array(slots);
	const slotOf = (key: string) =>
		createHmac("sha256", secret).update(key).digest().readUInt32BE(0) % slots;
	const ended = (i: number, t: number) =>
		t - (starts[i] as number) >= options.windowMs;
	return {
		hit(key) {
			const t = now();
			const i = slotOf(key);
			if (ended(i, t)) {
				starts[i] = t;
				counts[i] = 0;
			}
			if ((counts[i] as number) >= options.limit)
				throw rateLimited((starts[i] as number) + options.windowMs - t);
			counts[i] = (counts[i] as number) + 1;
		},
		forgive(key) {
			const i = slotOf(key);
			if (!ended(i, now()) && (counts[i] as number) > 0)
				counts[i] = (counts[i] as number) - 1;
		},
	};
}
