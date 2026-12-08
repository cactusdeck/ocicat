import { afterCommitIdle, type Ctx, runTx } from "@cactusdeck/pulso-core";
import { type CookieJar, createCookieJar } from "./cookieJar";
import { daysBetween, openDemoDb, shiftDates } from "./db";
import { createDemoApp, type DemoApp, type LivePeer } from "./demoApp";
import { DEMO_PATH } from "./paths";
import type { Persist } from "./persist";
import { createSimulations, type Simulations } from "./sim/simulations";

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

const BODYLESS = new Set(["GET", "HEAD"]);

export type EngineOptions = {
	/** The seed in the visitor's language. */
	loadSeed(): Promise<Seed>;
	persist: Persist;
	now: () => number;
	publicUrl: string;
	log?: (message: string) => void;
	schedule?: (fn: () => void, ms: number) => () => void;
	/** The browser stopped keeping the demo in the middle of the visit (quota). */
	onStorageLost?: () => void;
	/** The simulated teammate's pause between showing up and acting. */
	pause?: (ms: number) => Promise<void>;
};

type Running = {
	app: DemoApp;
	jar: CookieJar;
	sim: Simulations;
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

/**
 * What `take` reads of the database to keep it (its bytes, its change count):
 * in the write queue, so no other transaction is half done (a database held in
 * memory shows uncommitted rows to whoever copies it), and after the work
 * queued after the last commit.
 */
export async function snapshotOf<T>(ctx: Ctx, take: () => T): Promise<T> {
	await afterCommitIdle(ctx);
	let taken: { value: T } | null = null;
	await runTx(ctx, async () => {
		taken = { value: take() };
	});
	return (taken as { value: T } | null)?.value as T;
}

export function createEngine(options: EngineOptions): Engine {
	const { persist, now } = options;
	let running: Promise<Running> | null = null;
	let saving: Promise<void> = Promise.resolve();
	let dirty = false;
	/** The sign-in under way: requests that arrive together share it. */
	let signingIn: Promise<string> | null = null;
	const log =
		options.log ?? ((message: string) => console.warn(`[demo] ${message}`));

	/** The demo over `bytes`, its dates moved `shiftBy` days; nothing is left open when it fails. */
	async function open(bytes: Uint8Array, shiftBy: number): Promise<Running> {
		const db = await openDemoDb(bytes);
		try {
			if (shiftBy > 0) await shiftDates(db.drizzle, shiftBy);
			const app = createDemoApp(db, now, {
				publicUrl: options.publicUrl,
				...(options.log ? { log: options.log } : {}),
				...(options.schedule ? { schedule: options.schedule } : {}),
			});
			const sim = createSimulations(
				app,
				options.publicUrl,
				options.pause ? { pause: options.pause } : {},
			);
			return {
				app,
				sim,
				jar: createCookieJar(options.publicUrl),
				exportBytes: () => db.exportBytes(),
				changes: () => db.changes(),
				savedAt: -1,
				close: () => {
					sim.close();
					app.stop();
					db.close();
				},
			};
		} catch (err) {
			db.close();
			throw err;
		}
	}

	/**
	 * The browser's copy, or the seed. A copy that no longer opens (corrupt,
	 * or a release that cannot migrate it) is dropped for the seed: the demo
	 * must never stay broken until the visitor clears the site's data.
	 */
	async function start(fresh: boolean): Promise<Running> {
		const stored = fresh ? null : await persist.load();
		if (stored) {
			try {
				return await open(stored, 0);
			} catch (err) {
				log(
					`the saved demo could not be opened, it starts again: ${String(err)}`,
				);
				await persist.clear();
			}
		}
		const seed = await options.loadSeed();
		const run = await open(seed.bytes, daysBetween(seed.meta.builtAt, now()));
		await save(run);
		return run;
	}

	/** The running demo; a start that failed is tried again by the next request. */
	const current = (): Promise<Running> => {
		if (!running) {
			const starting = start(false);
			running = starting;
			starting.catch(() => {
				if (running === starting) running = null;
			});
		}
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
				const { bytes, changes } = await snapshotOf(run.app.ctx, () => {
					const changes = run.changes();
					return {
						changes,
						bytes: changes === run.savedAt ? null : run.exportBytes(),
					};
				});
				if (!bytes) return;
				const kept = persist.available;
				await persist.save(bytes);
				if (kept && !persist.available) options.onStorageLost?.();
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
			// Read once here: the browser's Request may have no body stream (Firefox).
			const body = BODYLESS.has(req.method)
				? undefined
				: await req.arrayBuffer();
			const res = new URL(req.url).pathname.startsWith(DEMO_PATH)
				? await run.sim.handle(req, body)
				: run.jar.absorb(await run.app.fetch(run.jar.attach(req, body)));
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
			// Set at once: a request that arrives meanwhile waits for the new
			// demo instead of opening the copy that is being dropped.
			const next = (async () => {
				// A start that failed has nothing to close.
				if (previous)
					await previous.then(
						(run) => run.close(),
						() => undefined,
					);
				await saving;
				await persist.clear();
				return start(true);
			})();
			running = next;
			next.catch(() => {
				if (running === next) running = null;
			});
			await next;
		},
		saved: () => saving,
	};
}
