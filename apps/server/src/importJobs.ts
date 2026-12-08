import {
	type Ctx,
	failImport,
	type ImportBundle,
	isImportReady,
	loadImportBundle,
	nextImportWork,
	readImportFile,
	runImportChunk,
} from "@cactusdeck/pulso-core";
import { PulsoError, type Text, thrownMessage } from "@cactusdeck/pulso-shared";

/**
 * The import runner (C11): ONE for the whole installation, one step at a
 * time. A step either reads an uploaded export (it becomes `ready` with its
 * preview, or `failed`) or writes the next piece of a started import (one
 * transaction of at most 200 tasks, 50 on PostgreSQL). Between steps it gives
 * the event loop back, so requests are served while an import runs. At most ONE parsed file
 * is in memory, for the whole process: the bundle read for a review (kept
 * for `IMPORT_REVIEW_KEEP_MS` while it waits, so the start does not parse the
 * file again) or of the import being written. It is dropped when the import
 * ends, fails or is cancelled, when another file has to be parsed, and when
 * the runner is idle with no review waiting for it; it is read again from the
 * stored file when needed (also after a restart, resuming where the last
 * piece left it).
 */

/**
 * How long the file read for a review stays in memory waiting for the admin
 * to start it (so the start does not parse it again); a review left longer,
 * discarded or replaced reads the file again when it starts.
 */
export const IMPORT_REVIEW_KEEP_MS = 10 * 60_000;

/** Looks for work this often (uploads and starts also kick it). */
export const IMPORT_EVERY_MS = 5_000;

/**
 * How long the runner waits after it could not write down an import's
 * failure (the database refuses writes, the disk is full) before it tries that
 * work again: trying at once would parse the file again and again.
 */
export const IMPORT_FAIL_RETRY_MS = 60_000;

/** What a failed import says when the cause is no `PulsoError` (its detail goes to the log). */
const UNEXPECTED: Text = {
	es: "La importación se detuvo por un error inesperado",
	en: "The import stopped because of an unexpected error",
};

export type ImportJobsOptions = {
	ctx: Ctx;
	everyMs?: number;
	/** Where an unexpected failure is reported (the import itself fails with a plain message). */
	error?: (line: string) => void;
	/** How a file is parsed (tests watch it); core's readers by default. */
	files?: {
		read: typeof readImportFile;
		load: typeof loadImportBundle;
	};
};

export type ImportJobs = {
	/**
	 * Does one step; `true` when there was something to do. `false` also after
	 * a failure that could not be written down: the pass ends and the work
	 * waits `IMPORT_FAIL_RETRY_MS`.
	 */
	step(): Promise<boolean>;
	/** The import whose parsed file is in memory, if any (at most one). */
	held(): string | null;
	/** Steps until nothing is left, unless a pass is running or the runner stopped; `true` when it ran. */
	runNow(): Promise<boolean>;
	/** Asks for a pass soon (after an upload or a start). Does nothing before `start()`. */
	kick(): void;
	/** Starts the timer and a first pass (an import cut by a restart resumes). */
	start(): void;
	/** Cancels the timer and waits for the step in progress; no step starts after it. */
	stop(): Promise<void>;
};

const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));

export function createImportJobs(opts: ImportJobsOptions): ImportJobs {
	const { ctx } = opts;
	const error = opts.error ?? ((line) => console.error(line));
	const files = opts.files ?? {
		read: readImportFile,
		load: loadImportBundle,
	};
	/** `until`: a review's copy, kept until then; `null` while the import is written. */
	let cached: {
		id: string;
		bundle: ImportBundle;
		until: number | null;
	} | null = null;
	let running: Promise<void> | null = null;
	let again = false;
	let started = false;
	let stopped = false;
	let timer: ReturnType<typeof setInterval> | null = null;
	/** The import whose failure could not be written down, and when to try again. */
	let stuck: { id: string; until: number } | null = null;

	/**
	 * Writes the import down as failed; `false` when that write failed too.
	 * Then nothing runs until `IMPORT_FAIL_RETRY_MS` has passed, and a retry
	 * that fails the same way says nothing new (`quiet`).
	 */
	async function fail(
		id: string,
		e: unknown,
		quiet: boolean,
	): Promise<boolean> {
		cached = null;
		if (!(e instanceof PulsoError) && !quiet)
			error(`Importación ${id}: ${thrownMessage(e)}`);
		try {
			await failImport(ctx, id, e instanceof PulsoError ? e.text : UNEXPECTED);
			return true;
		} catch (err) {
			if (!quiet)
				error(
					`Importación ${id}: no se pudo anotar el fallo (se reintenta cada minuto, sin repetir este aviso): ${thrownMessage(err)}`,
				);
			stuck = { id, until: ctx.now() + IMPORT_FAIL_RETRY_MS };
			return false;
		}
	}

	async function step(): Promise<boolean> {
		if (stuck && ctx.now() < stuck.until) return false;
		const quietFor = stuck?.id ?? null;
		stuck = null;
		const work = await nextImportWork(ctx);
		// Idle: only a review's copy stays, while it waits and for a while.
		if (!work) {
			const keep =
				cached?.until != null &&
				ctx.now() < cached.until &&
				(await isImportReady(ctx, cached.id));
			if (!keep) cached = null;
			return false;
		}
		const quiet = quietFor === work.id;
		// At most one parsed file at a time: whatever is held goes before
		// another file is parsed (the import it belongs to reads it again).
		if (cached?.id !== work.id) cached = null;
		if (work.kind === "read") {
			try {
				// Kept for the start, which then does not parse the file a second time.
				const bundle = await files.read(ctx, work.id);
				if (bundle)
					cached = {
						id: work.id,
						bundle,
						until: ctx.now() + IMPORT_REVIEW_KEEP_MS,
					};
			} catch (e) {
				return fail(work.id, e, quiet);
			}
			return true;
		}
		let bundle: ImportBundle;
		try {
			bundle = cached?.bundle ?? (await files.load(ctx, work.id));
			cached = { id: work.id, bundle, until: null };
		} catch (e) {
			return fail(work.id, e, quiet);
		}
		try {
			if ((await runImportChunk(ctx, work.id, bundle)) === "done")
				cached = null;
		} catch (e) {
			return fail(work.id, e, quiet);
		}
		return true;
	}

	async function pass(): Promise<void> {
		try {
			while (!stopped && (await step())) await nextTick();
		} catch (e) {
			error(`Importaciones: falló una pasada: ${thrownMessage(e)}`);
		}
	}

	async function runNow(): Promise<boolean> {
		if (stopped || running) return false;
		const current = pass().finally(() => {
			running = null;
			if (again && !stopped) {
				again = false;
				void runNow();
			}
		});
		running = current;
		await current;
		return true;
	}

	return {
		step,
		held: () => cached?.id ?? null,
		runNow,
		kick() {
			if (!started || stopped) return;
			if (running) again = true;
			else void runNow();
		},
		start() {
			if (started || stopped) return;
			started = true;
			timer = setInterval(() => {
				void runNow();
			}, opts.everyMs ?? IMPORT_EVERY_MS);
			timer.unref();
			void runNow();
		},
		async stop() {
			stopped = true;
			if (timer) clearInterval(timer);
			await running;
		},
	};
}
