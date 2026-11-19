import {
	type Ctx,
	type MailMessage,
	mailReady,
	markResult,
	type OutboxRow,
	queueDigests,
	renderDigest,
	renderNotice,
	scrubMailError,
	takeDue,
} from "@cactusdeck/pulso-core";

/**
 * The sending side of the mail outbox: core queues and decides (`mailOutbox.ts`),
 * this loop claims what is due, asks `render` for the message and hands it to
 * the mailer. Delivery is at least once (see `mailOutbox.ts`). Nothing here
 * logs an address, a message or a credential.
 */

/** The loop looks for due mail this often (retries are due times in the table, not timers). */
export const MAIL_EVERY_MS = 30_000;
/**
 * A send still unanswered after this counts as failed, so a hung server never
 * holds a pass (the adapter's own timeouts are 10 s per step).
 */
export const MAIL_SEND_TIMEOUT_MS = 30_000;
/**
 * Sends in flight at once. Each send opens its own SMTP connection and many
 * providers refuse more than a few at a time (Office 365 allows 3), so a
 * batch goes out two by two instead of all together.
 */
export const MAIL_CONCURRENCY = 2;

export type MailJobsOptions = {
	ctx: Ctx;
	/** The message for a claimed row, or `null` when nothing is left to say (the row is skipped). */
	render: (row: OutboxRow) => Promise<MailMessage | null>;
	/**
	 * `PULSO_TIMEZONE`: each pass first queues the daily digests due in this
	 * zone (core's `queueDigests`, one indexed query). Without it, no digests.
	 */
	timeZone?: string;
	everyMs?: number;
	/** Where a pass that broke says so; a failed send is recorded on its row instead. */
	error?: (line: string) => void;
};

export type MailJobs = {
	/** Runs one pass now unless one is running or the jobs were stopped; `true` when it ran. */
	runNow(): Promise<boolean>;
	/** Asks for a pass soon: now, or right after the one in progress. */
	kick(): void;
	/** Cancels the timer and waits for the batch in progress. */
	stop(): Promise<void>;
};

/** What each kind of row says: core's `renderNotice` and `renderDigest`. */
export function renderOutbox(
	ctx: Ctx,
): (row: OutboxRow) => Promise<MailMessage | null> {
	return async (row) =>
		row.kind === "notice" ? renderNotice(ctx, row) : renderDigest(ctx, row);
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function within<T>(p: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("Tiempo de envío agotado")), ms);
	});
	return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Mail on a timer: a pass every 30 seconds (and on `kick()`) queues the daily
 * digests that are due (with `timeZone`), then claims up to 20 due rows and
 * sends them, at most `MAIL_CONCURRENCY` at a time. Passes never overlap, the
 * timer never keeps the process alive, and a failure is recorded on its row
 * (retried by core), never thrown.
 */
export function startMailJobs(opts: MailJobsOptions): MailJobs {
	const { ctx, render } = opts;
	const error = opts.error ?? ((line) => console.error(line));
	let running: Promise<void> | null = null;
	let again = false;
	let stopped = false;

	async function attempt(row: OutboxRow): Promise<"sent" | "skipped"> {
		// Read at send time: a configuration removed since queueing means no mail.
		if (!(await mailReady(ctx)) || !ctx.mailer) return "skipped";
		const message = await render(row);
		if (message === null) return "skipped";
		await within(ctx.mailer.send(message), MAIL_SEND_TIMEOUT_MS);
		return "sent";
	}

	async function deliver(row: OutboxRow): Promise<void> {
		let result: "sent" | "skipped" | { error: string };
		try {
			result = await attempt(row);
		} catch (e) {
			result = { error: messageOf(e) };
		}
		await markResult(ctx, row.id, result);
	}

	async function pass(): Promise<void> {
		// The digests due now are queued due now, so this same pass sends them.
		if (opts.timeZone !== undefined)
			await queueDigests(ctx, ctx.now(), opts.timeZone).catch((e: unknown) =>
				error(
					`Correo: no se pudo preparar el resumen diario: ${scrubMailError(messageOf(e))}`,
				),
			);
		try {
			const due = await takeDue(ctx);
			// MAIL_CONCURRENCY workers take the claimed rows one after another.
			let next = 0;
			const worker = async () => {
				for (let row = due[next++]; row; row = due[next++])
					await deliver(row).catch((e: unknown) =>
						error(
							`Correo: no se pudo anotar un envío: ${scrubMailError(messageOf(e))}`,
						),
					);
			};
			await Promise.all(Array.from({ length: MAIL_CONCURRENCY }, worker));
		} catch (e) {
			error(
				`Correo: no se pudo leer la bandeja de salida: ${scrubMailError(messageOf(e))}`,
			);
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

	const timer = setInterval(() => {
		void runNow();
	}, opts.everyMs ?? MAIL_EVERY_MS);
	timer.unref();

	return {
		runNow,
		kick() {
			if (stopped) return;
			if (running) again = true;
			else void runNow();
		},
		async stop() {
			stopped = true;
			clearInterval(timer);
			await running;
		},
	};
}
