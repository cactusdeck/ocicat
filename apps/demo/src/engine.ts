import { afterCommitIdle } from "@cactusdeck/pulso-core";
import { type CookieJar, createCookieJar } from "./cookieJar";
import { daysBetween, openDemoDb, shiftDates } from "./db";
import { createDemoApp, type DemoApp, type LivePeer } from "./demoApp";
import type { Persist } from "./persist";

// What runs the demo inside its host (the Service Worker): the database comes
// from the browser's copy or, the first time, from the seed; every request
// goes through the cookie jar to the real app; after every change the whole
// database is saved again.

/** What `scripts/build-seed.mjs` writes next to the seeds (`seed.json`). */
export type SeedMeta = {
	/** When the seed was made (ms): its dates are moved by the days since. */
	builtAt: number;
};

export type Seed = { bytes: Uint8Array; meta: SeedMeta };

export type EngineOptions = {
	/** The seed in the visitor's language. */
	loadSeed(): Promise<Seed>;
	persist: Persist;
	now: () => number;
	publicUrl: string;
	log?: (message: string) => void;
	schedule?: (fn: () => void, ms: number) => () => void;
};

type Running = {
	app: DemoApp;
	jar: CookieJar;
	exportBytes(): Uint8Array;
	changes(): number;
	/** `changes()` when the last copy was saved; -1 before the first save. */
	savedAt: number;
	close(): void;
};

export type Engine = {
	/** Answers one request of the page with the real app. */
	handle(req: Request): Promise<Response>;
	/** Opens a live connection for the demo's session; null when it cannot. */
	openLive(peer: LivePeer): ReturnType<DemoApp["openLive"]>;
	/** Whether the browser keeps the demo between visits (known once it has opened). */
	persistent(): Promise<boolean>;
	/** Back to the seed: the browser's copy is dropped and the seed opened again. */
	reset(): Promise<void>;
	/** Resolves once every change made so far is saved. */
	saved(): Promise<void>;
};

export function createEngine(options: EngineOptions): Engine {
	const { persist, now } = options;
	let running: Promise<Running> | null = null;
	let saving: Promise<void> = Promise.resolve();
	let dirty = false;
	/** The sign-in under way: requests that arrive together share it. */
	let signingIn: Promise<string> | null = null;
	const log =
		options.log ?? ((message: string) => console.warn(`[demo] ${message}`));

	async function start(fresh: boolean): Promise<Running> {
		const stored = fresh ? null : await persist.load();
		let bytes = stored;
		let shiftBy = 0;
		if (!bytes) {
			const seed = await options.loadSeed();
			bytes = seed.bytes;
			shiftBy = daysBetween(seed.meta.builtAt, now());
		}
		const db = await openDemoDb(bytes);
		if (shiftBy > 0) await shiftDates(db.drizzle, shiftBy);
		const app = createDemoApp(db, now, {
			publicUrl: options.publicUrl,
			...(options.log ? { log: options.log } : {}),
			...(options.schedule ? { schedule: options.schedule } : {}),
		});
		const jar = createCookieJar(options.publicUrl);
		const run: Running = {
			app,
			jar,
			exportBytes: () => db.exportBytes(),
			changes: () => db.changes(),
			savedAt: -1,
			close: () => {
				app.stop();
				db.close();
			},
		};
		if (!stored) await save(run);
		return run;
	}

	const current = (): Promise<Running> => {
		running ??= start(false);
		return running;
	};

	/**
	 * The demo has no sign-in of its own: whenever the jar holds no live
	 * session (the first visit, after signing out, a session that expired) the
	 * person of the seed is signed in again through core.
	 */
	async function ensureSession(run: Running): Promise<string> {
		if (signingIn) return signingIn;
		const token = run.jar.get(run.app.cookieName);
		if (await run.app.sessionValid(token)) return token as string;
		signingIn ??= run.app
			.signInOwner()
			.then((fresh) => {
				run.jar.set(run.app.cookieName, fresh);
				return fresh;
			})
			.finally(() => {
				signingIn = null;
			});
		return signingIn;
	}

	/**
	 * Saves the whole database once the work after the last commit is done,
	 * when anything was written since the last copy (a read may write too:
	 * the session's last-seen time).
	 */
	function save(run: Running): Promise<void> {
		dirty = true;
		saving = saving
			.then(async () => {
				if (!dirty) return;
				dirty = false;
				await afterCommitIdle(run.app.ctx);
				const changes = run.changes();
				if (changes === run.savedAt) return;
				await persist.save(run.exportBytes());
				run.savedAt = changes;
			})
			// Never a rejected link: every later save hangs from this one.
			.catch((err: unknown) =>
				log(`the demo could not be saved: ${String(err)}`),
			);
		return saving;
	}

	return {
		async handle(req) {
			const run = await current();
			await ensureSession(run);
			const res = run.jar.absorb(await run.app.fetch(run.jar.attach(req)));
			void save(run);
			return res;
		},
		async openLive(peer) {
			const run = await current();
			return run.app.openLive(await ensureSession(run), peer);
		},
		async persistent() {
			await current();
			await saving;
			return persist.available;
		},
		async reset() {
			const previous = running;
			running = null;
			if (previous) (await previous).close();
			await saving;
			await persist.clear();
			running = start(true);
			await running;
		},
		saved: () => saving,
	};
}
