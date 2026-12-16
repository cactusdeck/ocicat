/**
 * Where each account last signed in successfully, by network: an account's
 * owner signing in from a network it used in the last `ttlMs` is not held back
 * by the per-account limit that a stranger can set off. In memory (single
 * process): a restart forgets it, and the owner's next success from a network
 * records it again. At most `maxKeys` pairs; past that, the least recently
 * used is forgotten.
 */
export type KnownLogins = {
	/** Records a successful sign-in of `account` from `network`. */
	remember(account: string, network: string): void;
	/** Whether `account` signed in from `network` within the last `ttlMs`. */
	knows(account: string, network: string): boolean;
	size(): number;
};

export function createKnownLogins(options: {
	ttlMs: number;
	maxKeys?: number;
	now?: () => number;
}): KnownLogins {
	const now = options.now ?? Date.now;
	const maxKeys = options.maxKeys ?? 50_000;
	/** Last success per `<account>|<network>`, least recently used first. */
	const seen = new Map<string, number>();
	const key = (account: string, network: string) => `${account}|${network}`;
	return {
		remember(account, network) {
			const k = key(account, network);
			seen.delete(k);
			seen.set(k, now());
			while (seen.size > maxKeys) {
				const oldest = seen.keys().next();
				if (oldest.done) break;
				seen.delete(oldest.value);
			}
		},
		knows(account, network) {
			const k = key(account, network);
			const at = seen.get(k);
			if (at === undefined) return false;
			if (now() - at > options.ttlMs) {
				seen.delete(k);
				return false;
			}
			return true;
		},
		size: () => seen.size,
	};
}
