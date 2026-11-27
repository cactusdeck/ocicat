import {
	type Ctx,
	purgeAbandonedImports,
	purgeDeletedTasks,
	purgeDeliveries,
	purgeEventDeliveries,
	purgeExpired,
	purgeNotifications,
	purgeOAuth,
	purgeOrphanFiles,
	purgeOutbox,
	purgeUnusedBrandAssets,
} from "@cactusdeck/pulso-core";
import { thrownMessage } from "@cactusdeck/pulso-shared";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** First sweep after the server has settled; then every 6 hours. */
export const FIRST_RUN_DELAY_MS = MINUTE;
export const RUN_EVERY_MS = 6 * 60 * MINUTE;

/** Soft-deleted tasks live 30 days before they go for good; read notices 90, unread ones 365. */
export const DELETED_TASK_AGE_MS = 30 * DAY;
export const READ_NOTICE_AGE_MS = 90 * DAY;
/** Finished webhook deliveries (sent, given up or skipped) are kept a week, for support (a workspace webhook keeps at most its last 50). */
export const WEBHOOK_DELIVERY_AGE_MS = 7 * DAY;
/** Unread notices (of people who left, say) are dropped after a year. */
export const UNREAD_NOTICE_AGE_MS = 365 * DAY;

/** One piece of housekeeping; `run` resolves with a short phrase saying what it did. */
export type JobStep = { name: string; run(): Promise<string> };

export function maintenanceSteps(ctx: Ctx): JobStep[] {
	return [
		{
			name: "tareas borradas",
			run: async () => {
				const r = await purgeDeletedTasks(ctx, DELETED_TASK_AGE_MS);
				return `${r.tasks} tareas borradas (${r.files} archivos)`;
			},
		},
		{
			name: "importaciones sin empezar",
			run: async () =>
				`${await purgeAbandonedImports(ctx)} importaciones sin empezar`,
		},
		{
			name: "archivos huérfanos",
			run: async () => `${await purgeOrphanFiles(ctx)} archivos huérfanos`,
		},
		{
			name: "logos sin usar",
			run: async () => `${await purgeUnusedBrandAssets(ctx)} logos sin usar`,
		},
		{
			name: "avisos",
			run: async () => {
				const gone = await purgeNotifications(
					ctx,
					READ_NOTICE_AGE_MS,
					UNREAD_NOTICE_AGE_MS,
				);
				return `${gone} avisos antiguos`;
			},
		},
		{
			name: "caducados",
			run: async () => {
				const r = await purgeExpired(ctx);
				return `${r.sessions} sesiones, ${r.passwordResets} enlaces de contraseña, ${r.invitations} invitaciones caducadas, ${r.emailVerifications} enlaces de verificación, ${r.unsubscribeTokens} enlaces de baja, ${r.githubDeliveries} entregas de GitHub`;
			},
		},
		{
			name: "OAuth",
			run: async () => {
				const r = await purgeOAuth(ctx);
				return `OAuth: ${r.codes} códigos, ${r.refresh} renovaciones, ${r.clients} clientes sin uso`;
			},
		},
		{
			name: "correos",
			run: async () => `${await purgeOutbox(ctx)} correos antiguos`,
		},
		{
			name: "webhooks",
			run: async () => {
				const now = ctx.now();
				const n =
					(await purgeDeliveries(ctx, now, WEBHOOK_DELIVERY_AGE_MS)) +
					(await purgeEventDeliveries(ctx, now, WEBHOOK_DELIVERY_AGE_MS));
				return `${n} entregas de webhook antiguas`;
			},
		},
	];
}

/** Runs every sweep once, in order, and returns the one-line summary (throws on the first failure). */
export async function runMaintenance(ctx: Ctx): Promise<string> {
	const parts: string[] = [];
	for (const step of maintenanceSteps(ctx)) parts.push(await step.run());
	return `Mantenimiento: ${parts.join("; ")}`;
}

export type JobsOptions = {
	ctx: Ctx;
	/**
	 * The steps of each sweep: a list, or a function asked again before every
	 * sweep (the active extension's steps come and go); the real sweeps by default.
	 */
	steps?: JobStep[] | (() => JobStep[]);
	firstDelayMs?: number;
	everyMs?: number;
	log?: (line: string) => void;
	error?: (line: string) => void;
};

export type Jobs = {
	/**
	 * Runs one sweep now unless one is already running or the jobs were stopped;
	 * resolves `true` when it ran, `false` when it was skipped.
	 */
	runNow(): Promise<boolean>;
	/** Cancels the timers and waits for a sweep in progress (it starts no further step). */
	stop(): Promise<void>;
};

/**
 * Housekeeping on a timer: first after 1 minute, then every 6 hours. Sweeps
 * never overlap (a tick that finds one running is skipped), a failing step is
 * logged and the next one still runs, the timers are unref'd so they never keep
 * the process alive, and `stop()` is for the shutdown to call first.
 */
export function startJobs(opts: JobsOptions): Jobs {
	const given = opts.steps ?? maintenanceSteps(opts.ctx);
	const stepsNow = typeof given === "function" ? given : () => given;
	const log = opts.log ?? ((line) => console.log(line));
	const error = opts.error ?? ((line) => console.error(line));
	let running: Promise<void> | null = null;
	let stopped = false;

	async function sweep(): Promise<void> {
		const parts: string[] = [];
		for (const step of stepsNow()) {
			if (stopped) break;
			try {
				parts.push(await step.run());
			} catch (e) {
				error(`Mantenimiento: falló «${step.name}»: ${thrownMessage(e)}`);
			}
		}
		if (parts.length > 0) log(`Mantenimiento: ${parts.join("; ")}`);
	}

	async function runNow(): Promise<boolean> {
		if (stopped || running) return false;
		const current = sweep().finally(() => {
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
		every = setInterval(tick, opts.everyMs ?? RUN_EVERY_MS);
		every.unref();
	}, opts.firstDelayMs ?? FIRST_RUN_DELAY_MS);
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
