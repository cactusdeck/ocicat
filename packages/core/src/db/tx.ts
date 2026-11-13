import type { Ctx } from "../ctx";
import type { Tx } from "./types";

// SQLite has a single writer and single-connection drivers (in-memory libSQL)
// reject a transaction opened while another is active. Transactions are
// therefore queued per database. A failed transaction never blocks the queue.
const queues = new WeakMap<object, Promise<unknown>>();
// Transactions currently running, to catch a nested runTx on a tx-scoped ctx.
const active = new WeakSet<object>();

/**
 * Runs `fn` in a write transaction, one at a time per `ctx.db`, and rethrows
 * the callback's error unchanged. Do not nest: services pass `tx` down to
 * helpers instead of calling `runTx` again. Nesting on a ctx whose `db` is the
 * `tx` throws; nesting on the outer ctx cannot be detected here and would wait
 * on itself forever, so never do it.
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
	const run = previous.then(() =>
		ctx.db.transaction(async (tx) => {
			active.add(tx);
			try {
				return await fn(tx);
			} finally {
				active.delete(tx);
			}
		}),
	);
	queues.set(
		ctx.db,
		run.catch(() => undefined),
	);
	return run;
}
