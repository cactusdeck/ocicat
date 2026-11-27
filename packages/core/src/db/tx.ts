import { type LiveEventItem, thrownMessage } from "@cactusdeck/pulso-shared";
import type { Ctx } from "../ctx";
import type { Tx } from "./types";

// RULE: in services, every statement that modifies data (insert/update/delete),
// even a single one, runs inside `runTx`. Reads use `ctx.db` directly.
//
// Why: SQLite has one writer. With a write transaction open, a plain write
// through the client fails at once with SQLITE_BUSY (busy_timeout is 0) and a
// second write transaction does too, while plain reads still succeed and see
// the data from before the transaction. Queuing every write per database
// turns that failure into a wait. A failed transaction never blocks the queue.
const queues = new WeakMap<object, Promise<unknown>>();

/** Work queued after the commit of a transaction (`queueAfterCommit`). */
type AfterCommitTask = () => Promise<void>;

/**
 * A transaction (or savepoint) while its callback runs: the database it
 * belongs to, the live events it announced and the work it queued for after
 * the commit. Present only while the callback runs, so it also tells a live
 * `tx` from a finished one.
 */
interface TxState {
	db: object;
	events: LiveEventItem[];
	after: AfterCommitTask[];
}
const running = new WeakMap<object, TxState>();

// After-commit work, chained per database apart from the write queue: the
// next write never waits for it, and it may write itself.
const afterChains = new WeakMap<object, Promise<void>>();

const stateOf = (tx: Tx, what: string): TxState => {
	const state = running.get(tx);
	if (!state)
		throw new Error(`${what} needs the tx of a running runTx callback`);
	return state;
};

/** Notes an event for after the commit of `tx`; used by `announce`. */
export function queueLiveEvent(tx: Tx, item: LiveEventItem): void {
	stateOf(tx, "announce()").events.push(item);
}

/**
 * Queues `task` to run once the transaction of `tx` has committed, after its
 * live events and outside the write queue (see `runTx`). Nothing runs when
 * the transaction, or the savepoint `tx` belongs to, fails.
 */
export function queueAfterCommit(tx: Tx, task: () => Promise<void>): void {
	stateOf(tx, "queueAfterCommit()").after.push(task);
}

const nested = () =>
	new Error(
		"runTx anidado: pasa la tx que ya tienes al helper; runTx cannot be nested",
	);

/**
 * Runs `fn` in a write transaction, one at a time per `ctx.db`, and rethrows
 * the callback's error unchanged. Do not nest: services pass `tx` down to
 * helpers instead of calling `runTx` again. Nesting is refused at once on a
 * ctx whose `db` is the `tx` (or a savepoint of it), and, when `ctx.txScope`
 * is set, on any ctx of the same database from inside the callback. Without
 * `txScope` a nested call on the outer ctx would wait on itself forever.
 *
 * Events announced with `announce(tx, ...)` are published once through
 * `ctx.bus`, after the commit and in announcing order. A failed transaction
 * publishes nothing; a bus that throws is logged and never reaches the caller.
 * Then the work queued with `queueAfterCommit` is chained, in order, after the
 * previous transaction's: `runTx` resolves without waiting for it (see
 * `afterCommitIdle`), and a failure there is only logged.
 */
export function runTx<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
	if (running.has(ctx.db)) return Promise.reject(nested());
	const scope = ctx.txScope;
	if (scope) {
		const current = scope.current();
		if (current !== undefined && running.get(current)?.db === ctx.db)
			return Promise.reject(nested());
	}
	const previous = queues.get(ctx.db) ?? Promise.resolve();
	const run = previous.then(async () => {
		const state: TxState = { db: ctx.db, events: [], after: [] };
		const result = await ctx.db.transaction(async (tx) => {
			running.set(tx, state);
			try {
				return await (scope ? scope.run(tx, () => fn(tx)) : fn(tx));
			} finally {
				running.delete(tx);
			}
		});
		if (state.events.length > 0) {
			try {
				ctx.bus.publish(state.events);
			} catch (e) {
				ctx.log.warn(`live events were not delivered: ${thrownMessage(e)}`);
			}
		}
		if (state.after.length > 0) chainAfterCommit(ctx, state.after);
		return result;
	});
	queues.set(
		ctx.db,
		run.catch(() => undefined),
	);
	return run;
}

function chainAfterCommit(ctx: Ctx, tasks: AfterCommitTask[]): void {
	const previous = afterChains.get(ctx.db) ?? Promise.resolve();
	afterChains.set(
		ctx.db,
		previous
			.then(async () => {
				for (const task of tasks) {
					try {
						await task();
					} catch (e) {
						ctx.log.warn(`after-commit work failed: ${thrownMessage(e)}`);
					}
				}
			})
			// Never a rejected link: every later chain hangs from this one.
			.catch(() => {}),
	);
}

/**
 * Resolves once every after-commit task queued so far on `ctx.db` (and any
 * queued while waiting) has run: for tests and for a clean shutdown.
 */
export async function afterCommitIdle(ctx: Pick<Ctx, "db">): Promise<void> {
	for (;;) {
		const chain = afterChains.get(ctx.db);
		if (!chain) return;
		await chain;
		if (afterChains.get(ctx.db) === chain) return;
	}
}

/**
 * Runs `fn` in a savepoint of `tx` (the tx of a running `runTx` callback, or
 * another savepoint). Its live events and after-commit work join the parent
 * only when it succeeds; when it fails they are dropped with its writes. A
 * `runTx` on a ctx whose `db` is the savepoint is refused like on the tx.
 */
export async function savepoint<T>(
	tx: Tx,
	fn: (sp: Tx) => Promise<T>,
): Promise<T> {
	const parent = stateOf(tx, "savepoint()");
	const state: TxState = { db: parent.db, events: [], after: [] };
	const result = await tx.transaction(async (sp) => {
		running.set(sp, state);
		try {
			return await fn(sp);
		} finally {
			running.delete(sp);
		}
	});
	parent.events.push(...state.events);
	parent.after.push(...state.after);
	return result;
}
