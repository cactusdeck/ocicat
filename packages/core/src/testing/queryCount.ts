import type { Ctx } from "../ctx";

type Counted = {
	execute: (...args: unknown[]) => Promise<unknown>;
	batch: (...args: unknown[]) => Promise<unknown>;
};

/**
 * Runs `run` and counts the statements sent to the database meanwhile (test
 * helper: it wraps the libSQL client of `ctx.db` and restores it afterwards,
 * so do not run two counts at once on one ctx).
 */
export async function countQueries<T>(
	ctx: Ctx,
	run: (ctx: Ctx) => Promise<T>,
): Promise<{ result: T; queries: number }> {
	const client = (ctx.db as unknown as { $client: Counted }).$client;
	const { execute, batch } = client;
	let queries = 0;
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
	}
}
