import { type Ctx, rollOverCycles } from "@cactusdeck/pulso-core";

const MINUTE = 60_000;

/** First pass shortly after the server has settled; then every 15 minutes. */
export const CYCLE_FIRST_RUN_DELAY_MS = 30_000;
export const CYCLE_RUN_EVERY_MS = 15 * MINUTE;

/**
 * The calendar day (`YYYY-MM-DD`) in an IANA zone at the instant `now` (ms):
 * what "today" means for cycles, which end at the end of the day where the team is.
 */
export function todayIn(timeZone: string, now: number): string {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	const part = (type: string) =>
		parts.find((p) => p.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

export type CycleJobsOptions = {
	ctx: Ctx;
	/** `PULSO_TIMEZONE`, already validated by the configuration. */
	timeZone: string;
	everyMs?: number;
	firstDelayMs?: number;
	log?: (line: string) => void;
	error?: (line: string) => void;
};

export type CycleJobs = {
	/** Runs one pass now unless one is running or the timer was stopped; `true` when it ran. */
	runNow(): Promise<boolean>;
	/** Cancels the timers and waits for a pass in progress. */
	stop(): Promise<void>;
};

/**
 * The cycle hand-over on a timer (spec 6.7): 30 seconds after start and then
 * every 15 minutes it closes the cycles that ended and moves their open tasks
 * on. Passes never overlap, a failing pass is logged and the timer carries on,
 * the timers never keep the process alive. It says something only when it did something.
 */
export function startCycleJobs(opts: CycleJobsOptions): CycleJobs {
	const log = opts.log ?? ((line) => console.log(line));
	const error = opts.error ?? ((line) => console.error(line));
	let running: Promise<void> | null = null;
	let stopped = false;

	async function pass(): Promise<void> {
		try {
			const today = todayIn(opts.timeZone, opts.ctx.now());
			const r = await rollOverCycles(opts.ctx, today);
			if (r.closed > 0 || r.created > 0)
				log(
					`Ciclos: ${r.closed} cerrados, ${r.carried} tareas traspasadas, ${r.created} creados`,
				);
		} catch (e) {
			error(
				`Ciclos: falló el traspaso: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	}

	async function runNow(): Promise<boolean> {
		if (stopped || running) return false;
		const current = pass().finally(() => {
			running = null;
		});
		running = current;
		await current;
		return true;
	}

	let every: ReturnType<typeof setInterval> | null = null;
	const tick = () => {
		void runNow();
	};
	const first = setTimeout(() => {
		tick();
		every = setInterval(tick, opts.everyMs ?? CYCLE_RUN_EVERY_MS);
		every.unref();
	}, opts.firstDelayMs ?? CYCLE_FIRST_RUN_DELAY_MS);
	first.unref();

	return {
		runNow,
		async stop() {
			stopped = true;
			clearTimeout(first);
			if (every) clearInterval(every);
			await running;
		},
	};
}
