import type { Ctx } from "../ctx";

type Counted = {
	execute: (...args: unknown[]) => Promise<unknown>;
	batch: (...args: unknown[]) => Promise<unknown>;
	transaction: (...args: unknown[]) => Promise<unknown>;
};

/**
 * Runs `run` and counts the statements sent to the database meanwhile (test
 * helper: it wraps the libSQL client of `ctx.db` and restores it afterwards,
 * so do not run two counts at once on one ctx). With `transactions`, the
 * statements of the transactions opened meanwhile count too.
 */
export async function countQueries<T>(
	ctx: Ctx,
	run: (ctx: Ctx) => Promise<T>,
	opts: { transactions?: boolean } = {},
): Promise<{ result: T; queries: number }> {
	const client = (ctx.db as unknown as { $client: Counted }).$client;
	const { execute, batch, transaction } = client;
	let queries = 0;
	if (opts.transactions)
		client.transaction = async (...args) => {
			const tx = (await transaction.apply(client, args)) as Pick<
				Counted,
				"execute" | "batch"
			>;
			const own = { execute: tx.execute, batch: tx.batch };
			tx.execute = (...a) => {
				queries++;
				return own.execute.apply(tx, a);
			};
			tx.batch = (...a) => {
				const list = a[0];
				queries += Array.isArray(list) ? list.length : 1;
				return own.batch.apply(tx, a);
			};
			return tx;
		};
	client.execute = (...args) => {
		queries++;
		return execute.apply(client, args);
	};
	client.batch = (...args) => {
		const list = args[0];
		queries += Array.isArray(list) ? list.length : 1;
		return batch.apply(client, args);
	};
	try {
		return { result: await run(ctx), queries };
	} finally {
		client.execute = execute;
		client.batch = batch;
		client.transaction = transaction;
	}
}
