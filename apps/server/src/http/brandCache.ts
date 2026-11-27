/**
 * The bytes of files that never change once stored (a brand image's `storageKey` is new for each
 * upload), kept in memory up to `maxBytes`, least recently used first out. Readers that ask at
 * the same time share one read, and everyone gets the same bytes: a hundred slow visitors of the
 * sign-in image hold one copy instead of a hundred. A missing file or a failed read is not kept.
 */
export interface BytesCache {
	load(
		key: string,
		read: () => Promise<Uint8Array | null>,
	): Promise<Uint8Array | null>;
	/** The bytes kept now. */
	size(): number;
}

export function createBytesCache(maxBytes: number): BytesCache {
	// A Map keeps insertion order: re-inserting on a hit makes the first key the least recent.
	const kept = new Map<string, Uint8Array>();
	const reading = new Map<string, Promise<Uint8Array | null>>();
	let total = 0;

	const keep = (key: string, data: Uint8Array) => {
		if (data.byteLength > maxBytes || kept.has(key)) return;
		kept.set(key, data);
		total += data.byteLength;
		for (const [oldKey, old] of kept) {
			if (total <= maxBytes) break;
			kept.delete(oldKey);
			total -= old.byteLength;
		}
	};

	return {
		load(key, read) {
			const hit = kept.get(key);
			if (hit) {
				kept.delete(key);
				kept.set(key, hit);
				return Promise.resolve(hit);
			}
			const pending = reading.get(key);
			if (pending) return pending;
			const started = read()
				.then((data) => {
					if (data) keep(key, data);
					return data;
				})
				.finally(() => reading.delete(key));
			reading.set(key, started);
			return started;
		},
		size: () => total,
	};
}
