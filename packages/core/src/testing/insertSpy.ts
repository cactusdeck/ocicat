import type { Ctx } from "../ctx";
import type { Tx } from "../db/types";

type InsertTable = Parameters<Tx["insert"]>[0];

/**
 * A ctx whose transactions report every multi-row `insert(...).values(rows)`
 * to `onValues` before running it. Lets a test assert how a service batches
 * its writes (and make one of them fail) without touching the service.
 */
export function withInsertSpy(
	ctx: Ctx,
	onValues: (table: InsertTable, rows: unknown[]) => void,
): Ctx {
	const db = new Proxy(ctx.db, {
		get(target, prop) {
			if (prop !== "transaction") {
				const value = Reflect.get(target, prop, target);
				return typeof value === "function" ? value.bind(target) : value;
			}
			return (fn: (tx: Tx) => Promise<unknown>, ...rest: unknown[]) =>
				(target.transaction as (...a: unknown[]) => Promise<unknown>)(
					(tx: Tx) =>
						fn(
							new Proxy(tx, {
								get(inner, p, receiver) {
									if (p !== "insert") return Reflect.get(inner, p, receiver);
									return (table: InsertTable) => {
										const query = inner.insert(table);
										return {
											values: (rows: unknown[]) => {
												onValues(table, rows);
												return query.values(rows as never);
											},
										};
									};
								},
							}),
						),
					...rest,
				);
		},
	});
	return { ...ctx, db };
}
