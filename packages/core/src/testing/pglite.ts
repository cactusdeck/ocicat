import { AsyncLocalStorage } from "node:async_hooks";
import type { PGlite } from "@electric-sql/pglite";

// PGlite for the test harness. PGlite has one session: a read through the
// database while a transaction of the same flow is open waits on that very
// transaction forever (libSQL and a real PostgreSQL would answer it). The
// guarded client turns that hang into an error at once, and lets
// countQueries see every statement.

/** Watches the statements a guarded client sends; set by countQueries. */
export type PgliteProbe = {
	onStatement: ((inTx: boolean, sql: string) => void) | null;
};

const sqlOf = (args: unknown[]): string =>
	typeof args[0] === "string" ? args[0] : "";

const probes = new WeakMap<object, PgliteProbe>();

/** The probe of a client made by `guardPglite`, or undefined for any other. */
export function pgliteProbe(client: unknown): PgliteProbe | undefined {
	return typeof client === "object" && client !== null
		? probes.get(client)
		: undefined;
}

/** The transaction (of which client) the current async flow runs inside. */
const runningTx = new AsyncLocalStorage<{ client: object; open: boolean }>();

const TX_READ =
	"lectura con ctx.db dentro de runTx: pasa tx (PGlite tiene una sola conexión y se quedaría esperando)";

type Fn = (...args: unknown[]) => Promise<unknown>;

/**
 * Wraps a PGlite so that `query`/`exec`/`sql`/`transaction` called on it from
 * inside one of its own transactions (instead of on the transaction's client)
 * reject at once. Independent flows still just wait for the transaction.
 */
export function guardPglite(pg: PGlite): PGlite {
	const probe: PgliteProbe = { onStatement: null };
	const assertOutsideTx = () => {
		const tx = runningTx.getStore();
		if (tx?.client === pg && tx.open) throw new Error(TX_READ);
	};
	const statement =
		(name: "query" | "exec" | "sql") =>
		async (...args: unknown[]) => {
			assertOutsideTx();
			probe.onStatement?.(false, sqlOf(args));
			return (pg[name] as Fn).apply(pg, args);
		};
	const countingTx = (tx: object) =>
		new Proxy(tx, {
			get(target, prop) {
				const value = Reflect.get(target, prop, target);
				if (
					(prop === "query" || prop === "exec" || prop === "sql") &&
					typeof value === "function"
				)
					return (...args: unknown[]) => {
						probe.onStatement?.(true, sqlOf(args));
						return (value as Fn).apply(target, args);
					};
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	const own: Record<string, unknown> = {
		query: statement("query"),
		exec: statement("exec"),
		sql: statement("sql"),
		transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
			assertOutsideTx();
			return pg.transaction(async (tx) => {
				const state = { client: pg, open: true };
				try {
					return await runningTx.run(state, () => callback(countingTx(tx)));
				} finally {
					state.open = false;
				}
			});
		},
	};
	const guarded = new Proxy(pg, {
		get(target, prop) {
			if (typeof prop === "string" && prop in own) return own[prop];
			// Private fields: methods and getters must see the real instance.
			const value = Reflect.get(target, prop, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	probes.set(guarded, probe);
	return guarded;
}
