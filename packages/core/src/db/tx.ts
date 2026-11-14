import type { LiveEventItem } from "@cactusdeck/pulso-shared";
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
// Transactions currently running, to catch a nested runTx on a tx-scoped ctx.
const active = new WeakSet<object>();

// Live events announced by the running transaction, published after it commits.
const pending = new WeakMap<object, LiveEventItem[]>();

/** Notes an event for after the commit of `tx`; used by `announce`. */
export function queueLiveEvent(tx: Tx, item: LiveEventItem): void {
	const list = pending.get(tx);
	if (!list)
		throw new Error("announce() needs the tx of a running runTx callback");
	list.push(item);
}

/**
 * Runs `fn` in a write transaction, one at a time per `ctx.db`, and rethrows
 * the callback's error unchanged. Do not nest: services pass `tx` down to
 * helpers instead of calling `runTx` again. Nesting on a ctx whose `db` is the
 * `tx` throws; nesting on the outer ctx cannot be detected here and would wait
 * on itself forever, so never do it.
 *
 * Events announced with `announce(tx, ...)` are published once through
 * `ctx.bus`, after the commit and in announcing order. A failed transaction
 * publishes nothing; a bus that throws is logged and never reaches the caller.
 */
export function runTx<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
	if (active.has(ctx.db)) {
		return Promise.reject(
			new Error(
				"runTx cannot be nested: pass the existing tx to the helper instead",
			),
		);
	}
	const previous = queues.get(ctx.db) ?? Promise.resolve();
	const run = previous.then(async () => {
		const events: LiveEventItem[] = [];
		const result = await ctx.db.transaction(async (tx) => {
			active.add(tx);
			pending.set(tx, events);
			try {
				return await fn(tx);
			} finally {
				active.delete(tx);
				pending.delete(tx);
			}
		});
		if (events.length > 0) {
			try {
				ctx.bus.publish(events);
			} catch (e) {
				ctx.log.warn(
					`live events were not delivered: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
		}
		return result;
	});
	queues.set(
		ctx.db,
		run.catch(() => undefined),
	);
	return run;
}
