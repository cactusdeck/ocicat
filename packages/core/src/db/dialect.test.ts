import { describe, expect, it } from "vitest";
import { PG_PREPARE_MAX, preparingShort } from "./dialect";

/** A stand-in for a postgres-js client: records what `unsafe` was asked. */
function fakeClient() {
	const calls: { query: string; params: unknown[]; options: unknown }[] = [];
	const client = {
		options: { parsers: {} },
		unsafe: (query: string, params: unknown[] = [], options?: unknown) => {
			calls.push({ query, params, options });
			return Promise.resolve([]);
		},
		begin: (callback: (sql: unknown) => unknown) => callback(fakeTx()),
	};
	const fakeTx = () => ({
		unsafe: client.unsafe,
		savepoint: (callback: (sql: unknown) => unknown) => callback(fakeTx()),
	});
	return { client, calls };
}

type Unsafe = {
	unsafe: (q: string, p?: unknown[], o?: unknown) => Promise<unknown>;
};
type InTx = Unsafe & {
	savepoint: (cb: (sql: Unsafe) => unknown) => unknown;
};

describe("preparingShort", () => {
	it("prepares short statements with parameters, and leaves the rest as they were", async () => {
		const { client, calls } = fakeClient();
		const pool = preparingShort(client);
		await pool.unsafe('select "id" from "tasks" where "id" = $1', ["t1"], {
			prepare: false,
		});
		// Without parameters a statement already goes in one round trip.
		await pool.unsafe("select 1", [], { prepare: false });
		const many = Array.from({ length: PG_PREPARE_MAX.params + 1 }, (_, i) => i);
		await pool.unsafe(
			`select 1 where 1 in (${many.map((i) => `$${i + 1}`).join(", ")})`,
			many,
			{ prepare: false },
		);
		await pool.unsafe(
			`select 1 where $1 = '${"x".repeat(PG_PREPARE_MAX.sqlLength)}'`,
			["x"],
			{ prepare: false },
		);
		expect(calls.map((c) => c.options)).toEqual([
			{ prepare: true },
			{ prepare: false },
			{ prepare: false },
			{ prepare: false },
		]);
		// Everything else goes through untouched.
		expect(pool.options).toBe(client.options);
	});

	it("also inside transactions and savepoints", async () => {
		const { client, calls } = fakeClient();
		const pool = preparingShort(client) as unknown as {
			begin: (cb: (sql: InTx) => unknown) => Promise<unknown>;
		};
		await pool.begin(async (tx) => {
			await tx.unsafe("update t set a = $1", [1], { prepare: false });
			await tx.savepoint((sp) =>
				sp.unsafe("update t set b = $1", [2], { prepare: false }),
			);
		});
		expect(calls.map((c) => c.options)).toEqual([
			{ prepare: true },
			{ prepare: true },
		]);
	});
});
