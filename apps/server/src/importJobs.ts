import {
	type Ctx,
	failImport,
	type ImportBundle,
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
 * back, so requests are served while an import runs. The bundle of the
 * import in progress is kept in memory; after a restart it is read again
 * from the file and the import resumes where its last piece left it.
 */

/** Looks for work this often (uploads and starts also kick it). */
export const IMPORT_EVERY_MS = 5_000;

const UNEXPECTED = "La importación se detuvo por un error inesperado";

export type ImportJobsOptions = {
	ctx: Ctx;
	everyMs?: number;
	/** Where an unexpected failure is reported (the import itself fails with a plain message). */
	error?: (line: string) => void;
};

export type ImportJobs = {
	/** Does one step; `true` when there was something to do. */
	step(): Promise<boolean>;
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
	let cached: { id: string; bundle: ImportBundle } | null = null;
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
		if (!work) return false;
		if (work.kind === "read") {
			try {
				const bundle = await readImportFile(ctx, work.id);
				// Kept: the admin usually starts what was just read.
				cached = bundle ? { id: work.id, bundle } : null;
			} catch (e) {
				await fail(work.id, e);
			}
			return true;
		}
		let bundle: ImportBundle;
		try {
			bundle =
				cached?.id === work.id
					? cached.bundle
					: await loadImportBundle(ctx, work.id);
			cached = { id: work.id, bundle };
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
