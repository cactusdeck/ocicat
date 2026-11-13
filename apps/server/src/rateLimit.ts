import { PulsoError } from "@cactusdeck/pulso-shared";

export type RateLimiter = {
	/** Counts a hit for `key`; throws `rate_limited` once the window's limit is spent. */
	hit(key: string): void;
	/** Throws `rate_limited` when `key` has spent its limit, without counting. */
	check(key: string): void;
	/** Counts one use (e.g. a failed attempt) for `key` without checking. */
	record(key: string): void;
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
	now?: () => number;
}): RateLimiter {
	const now = options.now ?? Date.now;
	const windows = new Map<string, { start: number; count: number }>();
	let lastSweep = now();

	function sweep(t: number): void {
		if (t - lastSweep < Math.min(SWEEP_EVERY_MS, options.windowMs)) return;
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

	function check(key: string): void {
		const t = now();
		sweep(t);
		const w = live(key, t);
		if (w && w.count >= options.limit) {
			throw new PulsoError(
				"rate_limited",
				"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
				{
					retryAfterSeconds: Math.ceil((w.start + options.windowMs - t) / 1000),
				},
			);
		}
	}

	function record(key: string): void {
		const t = now();
		sweep(t);
		const w = live(key, t);
		if (w) w.count += 1;
		else windows.set(key, { start: t, count: 1 });
	}

	return {
		check,
		record,
		hit(key) {
			check(key);
			record(key);
		},
		clear(key) {
			windows.delete(key);
		},
		size: () => windows.size,
	};
}
