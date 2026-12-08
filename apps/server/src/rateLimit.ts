import { PulsoError } from "@cactusdeck/pulso-shared";

export type RateLimiter = {
	/** Counts a hit for `key`; throws `rate_limited` once the window's limit is spent. */
	hit(key: string): void;
	/** Forgets `key` (e.g. after a successful login). */
	clear(key: string): void;
	/** Number of tracked keys (expired ones are swept lazily). */
	size(): number;
};

const SWEEP_EVERY_MS = 60_000;

/**
 * Fixed-window, in-memory limiter (single process; the data resets on restart).
 * Expired windows are ignored on read and swept at most once a minute, so the
 * map holds only keys seen within the last window.
 */
export function createRateLimiter(options: {
	limit: number;
	windowMs: number;
	/** Hard cap on tracked keys (default 50,000): expired first, then oldest evicted. */
	maxKeys?: number;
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

	function hit(key: string): void {
		const t = now();
		sweep(t);
		const w = live(key, t);
		if (w && w.count >= options.limit) {
			throw new PulsoError(
				"rate_limited",
				{
					es: "Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					en: "Too many attempts. Try again in a few minutes.",
				},
				{
					retryAfterSeconds: Math.ceil((w.start + options.windowMs - t) / 1000),
				},
			);
		}
		if (w) {
			w.count += 1;
			return;
		}
		if (windows.size >= maxKeys) {
			sweep(t, true);
			// Map order is insertion order, i.e. oldest window first.
			while (windows.size >= maxKeys) {
				const oldest = windows.keys().next();
				if (oldest.done) break;
				windows.delete(oldest.value);
			}
		}
		windows.set(key, { start: t, count: 1 });
	}

	return {
		hit,
		clear(key) {
			windows.delete(key);
		},
		size: () => windows.size,
	};
}
