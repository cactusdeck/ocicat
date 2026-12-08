import { PRODUCT } from "../../../scripts/product.mjs";

// Where the demo keeps its database between visits: the whole SQLite file, in
// the browser's IndexedDB. A save never overwrites the copy in use: it writes
// the new copy under a new key, then switches the pointer to it in a second,
// atomic step, so a save cut halfway leaves the previous copy whole.

export type Persist = {
	/** The last saved copy, or null (nothing saved, or no storage). */
	load(): Promise<Uint8Array | null>;
	save(bytes: Uint8Array): Promise<void>;
	clear(): Promise<void>;
	/** False when the browser keeps nothing (no IndexedDB, or it failed): the demo runs in memory. */
	readonly available: boolean;
};

/** A key-value store where each `write` is atomic: all of its entries or none (`undefined` deletes). */
export type SnapshotStore = {
	read(key: string): Promise<unknown>;
	write(entries: [key: string, value: unknown][]): Promise<void>;
};

const CURRENT = "current";
/** The version of the seed the saved copy came from. */
const VERSION = "version";
const copyKey = (n: number) => `copy:${n}`;

/**
 * `Persist` over any atomic store; the first failure turns it to memory only.
 * A copy saved under another `version` is as good as none.
 */
export function snapshotPersist(
	store: SnapshotStore | null,
	warn: (message: string) => void = () => {},
	version = "",
): Persist {
	let available = store !== null;
	// One save at a time: two at once would take the same next key.
	let queue: Promise<void> = Promise.resolve();
	const fail = (what: string, err: unknown) => {
		available = false;
		warn(`the demo's ${what} failed, it now runs in memory: ${String(err)}`);
	};

	async function saveNow(bytes: Uint8Array): Promise<void> {
		if (!store || !available) return;
		try {
			const current = await store.read(CURRENT);
			const previous = typeof current === "number" ? current : 0;
			const next = previous + 1;
			await store.write([[copyKey(next), bytes]]);
			await store.write([
				[CURRENT, next],
				[VERSION, version],
				[copyKey(previous), undefined],
			]);
		} catch (err) {
			fail("save", err);
		}
	}

	async function clearNow(): Promise<void> {
		if (!store || !available) return;
		try {
			const current = await store.read(CURRENT);
			await store.write([
				[CURRENT, undefined],
				...(typeof current === "number"
					? [[copyKey(current), undefined] as [string, unknown]]
					: []),
			]);
		} catch (err) {
			fail("storage", err);
		}
	}

	const queued = (work: () => Promise<void>): Promise<void> => {
		const run = queue.then(work);
		queue = run;
		return run;
	};

	return {
		get available() {
			return available;
		},
		async load() {
			if (!store || !available) return null;
			try {
				const current = await store.read(CURRENT);
				if (typeof current !== "number") return null;
				if (((await store.read(VERSION)) ?? "") !== version) return null;
				const bytes = await store.read(copyKey(current));
				return bytes instanceof Uint8Array ? bytes : null;
			} catch (err) {
				fail("storage", err);
				return null;
			}
		},
		save: (bytes) => queued(() => saveNow(bytes)),
		clear: () => queued(clearNow),
	};
}

const STORE = "snapshots";

function request<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

/** One IndexedDB database with one object store; each `write` is one transaction. */
function idbStore(factory: IDBFactory, dbName: string): SnapshotStore {
	let opening: Promise<IDBDatabase> | null = null;
	const open = () => {
		opening ??= new Promise<IDBDatabase>((resolve, reject) => {
			const req = factory.open(dbName, 1);
			req.onupgradeneeded = () => req.result.createObjectStore(STORE);
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => reject(req.error);
			req.onblocked = () => reject(new Error("IndexedDB is blocked"));
		});
		return opening;
	};
	return {
		async read(key) {
			const db = await open();
			return request(
				db.transaction(STORE, "readonly").objectStore(STORE).get(key),
			);
		},
		async write(entries) {
			const db = await open();
			const tx = db.transaction(STORE, "readwrite");
			const done = new Promise<void>((resolve, reject) => {
				tx.oncomplete = () => resolve();
				tx.onabort = () => reject(tx.error ?? new Error("aborted"));
				tx.onerror = () => reject(tx.error);
			});
			const store = tx.objectStore(STORE);
			for (const [key, value] of entries) {
				if (value === undefined) store.delete(key);
				else store.put(value, key);
			}
			await done;
		},
	};
}

/** The demo's copy in this browser's IndexedDB; memory only where there is none. */
export function idbPersist(
	dbName = `${PRODUCT.slug}-demo`,
	warn?: (message: string) => void,
	version?: string,
): Persist {
	let factory: IDBFactory | undefined;
	try {
		factory = globalThis.indexedDB;
	} catch {
		// Reading it throws where storage is blocked for the site.
		factory = undefined;
	}
	return snapshotPersist(
		factory ? idbStore(factory, dbName) : null,
		warn,
		version,
	);
}
