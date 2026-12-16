import { OcicatError } from "@ocicat/shared";

export type RateLimiter = {
	/** Counts a hit for `key`; throws `rate_limited` once the window's limit is spent. */
	hit(key: string): void;
	/** Forgets `key` (e.g. after a successful login). */
	clear(key: string): void;
	/** Takes back one hit of `key`'s live window (a counted attempt that turned out fine). */
	forgive(key: string): void;
	/** Number of tracked keys (expired ones are swept lazily). */
	size(): number;
};

const SWEEP_EVERY_MS = 60_000;

/**
 * What a full limiter does with a key it is not tracking yet. `refuse`: it is
 * limited (`rate_limited`) until a window expires, so whoever fills the map
 * never resets a live counter (attempt counters). `admit`: it passes without
 * being counted (a fair share of load, where refusing would hurt more).
 */
export type WhenFull = "refuse" | "admit";

/**
 * Fixed-window, in-memory limiter (single process; the data resets on restart).
 * Expired windows are ignored on read and swept at most once a minute, so the
 * map holds only keys seen within the last window. A live window is never
 * dropped to make room: memory is bounded by `maxKeys` and `whenFull`.
 */
export function createRateLimiter(options: {
	limit: number;
	windowMs: number;
	/** Hard cap on tracked keys (default 50,000); expired windows make room first. */
	maxKeys?: number;
	/** What a new key gets while the map is full of live windows (default `refuse`). */
	whenFull?: WhenFull;
	now?: () => number;
}): RateLimiter {
	const now = options.now ?? Date.now;
	const windows = new Map<string, { start: number; count: number }>();
	const maxKeys = options.maxKeys ?? 50_000;
	let lastSweep = now();

	function sweep(t: number, force = false): void {
		if (!force && t - lastSweep < Math.min(SWEEP_EVERY_MS, options.windowMs))
			return;
		lastSweep = t;
		for (const [k, w] of windows) {
			if (t - w.start >= options.windowMs) windows.delete(k);
		}
	}

	function live(key: string, t: number) {
		const w = windows.get(key);
		if (w && t - w.start >= options.windowMs) {
			windows.delete(key);
			return undefined;
		}
		return w;
	}

	function limited(start: number, t: number): OcicatError {
		return new OcicatError(
			"rate_limited",
			{
				es: "Demasiados intentos. Vuelve a intentarlo en unos minutos.",
				en: "Too many attempts. Try again in a few minutes.",
			},
			{
				retryAfterSeconds: Math.max(
					1,
					Math.ceil((start + options.windowMs - t) / 1000),
				),
			},
		);
	}

	function hit(key: string): void {
		const t = now();
		sweep(t);
		const w = live(key, t);
		if (w && w.count >= options.limit) throw limited(w.start, t);
		if (w) {
			w.count += 1;
			return;
		}
		if (windows.size >= maxKeys) {
			sweep(t, true);
			if (windows.size >= maxKeys) {
				if (options.whenFull === "admit") return;
				// Map order is insertion order: the first window is the next to expire.
				const oldest = windows.values().next();
				throw limited(oldest.done ? t : oldest.value.start, t);
			}
		}
		windows.set(key, { start: t, count: 1 });
	}

	return {
		hit,
		clear(key) {
			windows.delete(key);
		},
		forgive(key) {
			const w = live(key, now());
			if (w && w.count > 0) w.count -= 1;
		},
		size: () => windows.size,
	};
}
