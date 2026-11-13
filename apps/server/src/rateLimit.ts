import { PulsoError } from "@cactusdeck/pulso-shared";

export type RateLimiter = {
	/** Counts a hit for `key`; throws `rate_limited` once the window's limit is spent. */
	hit(key: string): void;
};

/** Fixed-window, in-memory limiter (single process; the data resets on restart). */
export function createRateLimiter(options: {
	limit: number;
	windowMs: number;
	now?: () => number;
}): RateLimiter {
	const now = options.now ?? Date.now;
	const windows = new Map<string, { start: number; count: number }>();
	return {
		hit(key) {
			const t = now();
			for (const [k, w] of windows) {
				if (t - w.start >= options.windowMs) windows.delete(k);
			}
			const current = windows.get(key);
			if (!current) {
				windows.set(key, { start: t, count: 1 });
				return;
			}
			if (current.count >= options.limit) {
				const retryAfterSeconds = Math.ceil(
					(current.start + options.windowMs - t) / 1000,
				);
				throw new PulsoError(
					"rate_limited",
					"Demasiados intentos. Espera un momento e inténtalo de nuevo.",
					{ retryAfterSeconds },
				);
			}
			current.count += 1;
		},
	};
}
