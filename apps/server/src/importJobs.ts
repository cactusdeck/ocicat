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
import { PulsoError } from "@cactusdeck/pulso-shared";

/**
 * The import runner (C11): ONE for the whole installation, one step at a
 * time. A step either reads an uploaded export (it becomes `ready` with its
 * preview, or `failed`) or writes the next piece of a started import (one
 * transaction of at most 200 tasks). Between steps it gives the event loop
 * back, so requests are served while an import runs. At most ONE parsed file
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

const UNEXPECTED = "La importación se detuvo por un error inesperado";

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
	/** Does one step; `true` when there was something to do. */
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

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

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

	async function fail(id: string, e: unknown): Promise<void> {
		cached = null;
		if (!(e instanceof PulsoError)) error(`Importación ${id}: ${messageOf(e)}`);
		await failImport(
			ctx,
			id,
			e instanceof PulsoError ? e.message : UNEXPECTED,
		).catch((err: unknown) =>
			error(`Importación ${id}: no se pudo anotar el fallo: ${messageOf(err)}`),
		);
	}

	async function step(): Promise<boolean> {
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
				await fail(work.id, e);
			}
			return true;
		}
		let bundle: ImportBundle;
		try {
			bundle = cached?.bundle ?? (await files.load(ctx, work.id));
			cached = { id: work.id, bundle, until: null };
		} catch (e) {
			await fail(work.id, e);
			return true;
		}
		try {
			if ((await runImportChunk(ctx, work.id, bundle)) === "done")
				cached = null;
		} catch (e) {
			await fail(work.id, e);
		}
		return true;
	}

	async function pass(): Promise<void> {
		try {
			while (!stopped && (await step())) await nextTick();
		} catch (e) {
			error(`Importaciones: falló una pasada: ${messageOf(e)}`);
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
