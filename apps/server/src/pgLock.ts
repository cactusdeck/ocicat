import type postgres from "postgres";

// "One Pulso per database" with PostgreSQL: a session advisory lock on a
// dedicated connection. A session lock lives exactly as long as its
// connection, and postgres-js would reconnect without it, so while Pulso
// runs `watchLock` keeps checking that the session holding it is still there.

/** Fixed key of the session lock: "Pulso" in ASCII. */
export const PG_LOCK_KEY = 345567425391;
/** Takes the lock without waiting and names the session that holds it. */
export const PG_LOCK_SQL = `SELECT pg_try_advisory_lock(${PG_LOCK_KEY}) AS locked, pg_backend_pid() AS pid`;
/** How often the running server checks that its lock session is still there. */
export const PG_LOCK_CHECK_MS = 30_000;
/** A check or a new attempt that takes longer than this has failed. */
const PG_LOCK_ANSWER_MS = 5_000;
/** First wait after a failed attempt to take the lock again; it doubles up to `PG_LOCK_CHECK_MS`. */
const PG_LOCK_FIRST_RETRY_MS = 1_000;
/** Exit code of a Pulso that stopped because another one took its lock. */
export const EXIT_LOCK_TAKEN = 3;

/** A connection holding the lock, and its PostgreSQL session (`pg_backend_pid()`). */
export type LockHold = { client: postgres.Sql; pid: unknown };

/** Opens a dedicated lock client with these options (TLS already set). */
export type LockOpen = (
	options: postgres.Options<Record<string, postgres.PostgresType>>,
) => postgres.Sql;

/**
 * The options of every lock client: one connection, never recycled
 * (postgres-js would drop a session lock with it) and never closed for
 * being idle; `onclose` tells the watcher at once.
 */
export const lockClientOptions = (onclose?: () => void) => ({
	max: 1,
	max_lifetime: null,
	// 0 = never closed for being idle (the lock lives on this connection).
	idle_timeout: 0,
	onnotice: () => {},
	...(onclose ? { onclose } : {}),
});

/** `promise`, or a network-like failure ("sin respuesta en N s") after `ms`. */
export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
	// The losing side may still reject later: never unhandled.
	promise.catch(() => {});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() =>
				reject(
					Object.assign(
						new Error(`sin respuesta en ${Math.round(ms / 100) / 10} s`),
						{ code: "ATTEMPT_TIMEOUT" },
					),
				),
			Math.max(0, ms),
		);
	});
	return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Takes the lock on a fresh client: the hold, or `null` when another session
 * has it. When that session is `previousPid` (this Pulso's own, from before
 * the cut: PostgreSQL may not have noticed the dead connection yet), it is
 * ended first. Throws when PostgreSQL does not answer.
 */
export async function takeLockAgain(
	open: LockOpen,
	previousPid: unknown,
	onclose?: (client: postgres.Sql) => void,
): Promise<LockHold | null> {
	let client: postgres.Sql | undefined;
	client = open({
		...lockClientOptions(() => {
			if (client) onclose?.(client);
		}),
		connect_timeout: PG_LOCK_ANSWER_MS / 1000,
	});
	const fresh = client;
	const take = async () =>
		(await withDeadline(fresh.unsafe(PG_LOCK_SQL), PG_LOCK_ANSWER_MS))[0] as
			| { locked?: unknown; pid?: unknown }
			| undefined;
	try {
		let row = await take();
		if (row?.locked !== true && typeof previousPid === "number") {
			const [holder] = await withDeadline(
				fresh.unsafe(
					`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 1 AND classid = ${Math.floor(PG_LOCK_KEY / 2 ** 32)} AND objid = ${PG_LOCK_KEY % 2 ** 32} AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
				),
				PG_LOCK_ANSWER_MS,
			);
			if ((holder as { pid?: unknown } | undefined)?.pid === previousPid) {
				// Waits up to 5 s for that session to end (PostgreSQL 14+).
				await withDeadline(
					fresh.unsafe(
						`SELECT pg_terminate_backend(${previousPid}, ${PG_LOCK_ANSWER_MS})`,
					),
					PG_LOCK_ANSWER_MS * 2,
				);
				row = await take();
			}
		}
		if (row?.locked !== true) {
			await fresh.end({ timeout: 0 }).catch(() => {});
			return null;
		}
		return { client: fresh, pid: row.pid };
	} catch (err) {
		fresh.end({ timeout: 0 }).catch(() => {});
		throw err;
	}
}

export type LockWatch = {
	/** The connection of `client` closed; a client that no longer holds the lock is ignored. */
	closed(client: postgres.Sql): void;
	/** Ends the checks (and waits for one in progress); resolves with the current hold. */
	stop(): Promise<LockHold>;
};

/**
 * Keeps the lock while the server runs. Every `PG_LOCK_CHECK_MS` (and at
 * once when the lock connection closes) it checks that the session holding
 * the lock is still the one it took it on; if not, it takes it again on a
 * fresh connection (`relock`). Then:
 * - taken again: says so and goes on;
 * - another process has it: `onTaken` (once) and no more checks: the server
 *   stops, so that two never write at the same time;
 * - PostgreSQL does not answer: says so and retries after 1, 2, 4… s, up to
 *   every 30 s, until it answers.
 */
export function watchLock(opts: {
	hold: LockHold;
	relock: (previousPid: unknown) => Promise<LockHold | null>;
	log: (line: string) => void;
	onTaken: (message: string) => void;
	/** `host:port/database`, for the messages. */
	where: string;
	/** One line of an error, without secrets. */
	reason?: (err: unknown) => string;
}): LockWatch {
	const reason =
		opts.reason ??
		((err: unknown) => (err instanceof Error ? err.message : String(err)));
	let hold = opts.hold;
	let lost = false;
	let stopped = false;
	let failures = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void> | null = null;

	const schedule = (ms: number) => {
		if (stopped) return;
		clearTimeout(timer);
		timer = setTimeout(() => void check(), ms);
		timer.unref?.();
	};

	const stillHeld = async (): Promise<boolean> => {
		try {
			const [row] = await withDeadline(
				hold.client.unsafe("SELECT pg_backend_pid() AS pid"),
				PG_LOCK_ANSWER_MS,
			);
			return (row as { pid?: unknown } | undefined)?.pid === hold.pid;
		} catch {
			return false;
		}
	};

	const markLost = () => {
		if (lost) return;
		lost = true;
		opts.log(
			`Se cortó la conexión que guarda el bloqueo de PostgreSQL (${opts.where}): Pulso lo vuelve a pedir en una conexión nueva.`,
		);
		hold.client.end({ timeout: 0 }).catch(() => {});
	};

	const pass = async () => {
		if (!lost) {
			const held = await stillHeld();
			if (stopped) return;
			// `closed()` may have come while the check was out: it counts.
			if (held && !lost) return schedule(PG_LOCK_CHECK_MS);
			markLost();
		}
		let next: LockHold | null;
		try {
			next = await opts.relock(hold.pid);
		} catch (err) {
			failures++;
			const wait = Math.min(
				PG_LOCK_FIRST_RETRY_MS * 2 ** (failures - 1),
				PG_LOCK_CHECK_MS,
			);
			opts.log(
				`No se puede volver a pedir el bloqueo de PostgreSQL (${opts.where}): ${reason(err)}. Se reintenta en ${wait / 1000} s.`,
			);
			return schedule(wait);
		}
		if (stopped) {
			await next?.client.end({ timeout: 0 }).catch(() => {});
			return;
		}
		if (next === null) {
			stopped = true;
			opts.onTaken(
				`Otro Pulso tomó el bloqueo de esta base de datos (${opts.where}) mientras la conexión estaba cortada. Este Pulso se detiene (código de salida ${EXIT_LOCK_TAKEN}) para que nunca escriban dos a la vez.`,
			);
			return;
		}
		hold = next;
		lost = false;
		failures = 0;
		opts.log(`Pulso recuperó el bloqueo de PostgreSQL (${opts.where}).`);
		schedule(PG_LOCK_CHECK_MS);
	};

	const check = () => {
		if (stopped || running) return;
		running = pass().finally(() => {
			running = null;
		});
	};

	schedule(PG_LOCK_CHECK_MS);
	return {
		closed(client) {
			if (stopped || lost || client !== hold.client) return;
			markLost();
			if (running) return;
			schedule(0);
		},
		async stop() {
			stopped = true;
			clearTimeout(timer);
			await running;
			return hold;
		},
	};
}
