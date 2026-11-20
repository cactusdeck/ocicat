import type { Ctx } from "../ctx";
import { statementProbe } from "./probe";

type Counted = {
	execute: (...args: unknown[]) => Promise<unknown>;
	batch: (...args: unknown[]) => Promise<unknown>;
	transaction: (...args: unknown[]) => Promise<unknown>;
};

/**
 * Runs `run` and counts the statements sent to the database meanwhile (test
 * helper: it wraps the libSQL client of `ctx.db`, or watches the probe of the
 * harness's PostgreSQL client, and restores it afterwards, so do not run two counts at
 * once on one ctx). With `transactions`, the statements of the transactions
 * opened meanwhile count too.
 */
export async function countQueries<T>(
	ctx: Ctx,
	run: (ctx: Ctx) => Promise<T>,
	opts: { transactions?: boolean } = {},
): Promise<{ result: T; queries: number }> {
	const client = (ctx.db as unknown as { $client: Counted }).$client;
	const probe = statementProbe(client);
	if (probe) {
		let queries = 0;
		probe.onStatement = (inTx) => {
			if (!inTx || opts.transactions) queries++;
		};
		try {
			return { result: await run(ctx), queries };
		} finally {
			probe.onStatement = null;
		}
	}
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

type TxClient = {
	transaction: (...a: unknown[]) => Promise<{
		execute: (...a: unknown[]) => Promise<unknown>;
	}>;
};

/** SQL text of every statement run inside transactions while `run` works. */
export async function txStatements(
	ctx: Ctx,
	run: () => Promise<unknown>,
): Promise<string[]> {
	const seen: string[] = [];
	const client = (ctx.db as unknown as { $client: TxClient }).$client;
	const probe = statementProbe(client);
	if (probe) {
		probe.onStatement = (inTx, text) => {
			if (inTx) seen.push(text);
		};
		try {
			await run();
		} finally {
			probe.onStatement = null;
		}
		return seen;
	}
	const original = client.transaction;
	client.transaction = async (...args) => {
		const t = await original.apply(client, args);
		const exec = t.execute;
		t.execute = (...a: unknown[]) => {
			const q = a[0];
			seen.push(typeof q === "string" ? q : String((q as { sql: string }).sql));
			return exec.apply(t, a);
		};
		return t;
	};
	try {
		await run();
	} finally {
		client.transaction = original;
	}
	return seen;
}
