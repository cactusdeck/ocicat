import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx";
import { testEngine } from "../testing/engine";
import {
	expectDefined,
	seedProject,
	seedSetup,
	seedTask,
} from "../testing/fixtures";
import { createTestCtx, TEST_EPOCH } from "../testing/harness";
import {
	ancestorsOf,
	execRaw,
	inJsonList,
	isPreparable,
	jsonRows,
	jsonText,
	PG_PREPARE_MAX,
	preparingShort,
	rowsRaw,
} from "./dialect";
import { instanceSettings, tasks } from "./schema";
import { runTx } from "./tx";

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
			`select greatest(${many.map((i) => `$${i + 1}`).join(", ")})`,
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

	it("never prepares a list of values: its text changes with its length", async () => {
		const { client, calls } = fakeClient();
		const pool = preparingShort(client);
		const list = (n: number) =>
			Array.from({ length: n }, (_, i) => `$${i + 1}`).join(", ");
		for (const n of [1, 2, 3]) {
			const ids = Array.from({ length: n }, (_, i) => `t${i}`);
			await pool.unsafe(
				`select "id" from "tasks" where "tasks"."id" in (${list(n)})`,
				ids,
			);
			await pool.unsafe(
				`delete from "tasks" where "tasks"."id" not in (${list(n)})`,
				ids,
			);
		}
		// The rows of a multi-row insert, a tuple each.
		await pool.unsafe(
			'insert into "labels" ("id", "name") values ($1, $2), ($3, $4)',
			["a", "A", "b", "B"],
		);
		// One row, or a statement by id, keeps one text per call site.
		await pool.unsafe('insert into "labels" ("id", "name") values ($1, $2)', [
			"a",
			"A",
		]);
		await pool.unsafe('update "tasks" set "title" = $1 where "id" = $2', [
			"T",
			"t1",
		]);
		expect(calls.map((c) => c.options)).toEqual([
			...Array.from({ length: 7 }, () => undefined),
			{ prepare: true },
			{ prepare: true },
		]);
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

const ENGINES = ["sqlite", "postgres"] as const;

/** `n` text ids: `k000`, `k001`, … */
const keys = (n: number, from = 0) =>
	Array.from({ length: n }, (_, i) => `k${String(from + i).padStart(3, "0")}`);

/** Puts `n` settings `k000…` (value `v<i>`) in with one statement: a JSON parameter. */
async function putSettings(ctx: Ctx, n: number): Promise<void> {
	const rows = keys(n).map((key, i) => ({ key, value: `v${i}` }));
	await runTx(ctx, (tx) =>
		execRaw(
			tx,
			sql`INSERT INTO instance_settings (key, value) SELECT j.key, j.value FROM ${jsonRows(
				tx,
				"j",
				[
					{ name: "key", type: "text" },
					{ name: "value", type: "text" },
				],
				rows,
			)}`,
		),
	);
}

describe.each(ENGINES)("JSON sets on %s", (dialect) => {
	it("inJsonList: 1, 50 and 500 ids give exactly those rows, with one parameter and the same SQL", async () => {
		const ctx = await createTestCtx({ dialect });
		await putSettings(ctx, 1000);
		const texts = new Set<string>();
		for (const n of [1, 50, 500]) {
			// Every other id, plus ids that match nothing.
			const wanted = keys(n * 2)
				.filter((_, i) => i % 2 === 0)
				.slice(0, n);
			const ids = [...wanted, "missing-1", "missing-2"];
			const query = ctx.db
				.select({ key: instanceSettings.key })
				.from(instanceSettings)
				.where(inJsonList(ctx.db, instanceSettings.key, ids));
			const { sql: text, params } = query.toSQL();
			texts.add(text);
			expect(params).toHaveLength(1);
			expect(isPreparable(text, params)).toBe(true);
			const found = (await query).map((r) => r.key).sort();
			expect(found).toEqual([...wanted].sort());
		}
		expect(texts.size).toBe(1);
		// An empty list matches nothing (and is still one parameter).
		const none = await ctx.db
			.select({ key: instanceSettings.key })
			.from(instanceSettings)
			.where(inJsonList(ctx.db, instanceSettings.key, []));
		expect(none).toEqual([]);
	});

	it("inJsonList and jsonRows carry quotes, backslashes, newlines and Unicode as they are", async () => {
		const ctx = await createTestCtx({ dialect });
		const odd = [
			"a'b",
			'c"d',
			"e\\f",
			"ñandú",
			"🦊x",
			"x)--",
			"$1",
			"?",
			"[1]",
			"tab\there",
			"line\nbreak",
			"x".repeat(20_000),
		];
		await runTx(ctx, (tx) =>
			execRaw(
				tx,
				sql`INSERT INTO instance_settings (key, value) SELECT j.key, j.value FROM ${jsonRows(
					tx,
					"j",
					[
						{ name: "key", type: "text" },
						{ name: "value", type: "text" },
					],
					odd.map((key, i) => ({ key, value: `v${i}` })),
				)}`,
			),
		);
		const found = await ctx.db
			.select()
			.from(instanceSettings)
			.where(
				inJsonList(ctx.db, instanceSettings.key, [...odd, "A'B", "nandu"]),
			);
		expect(new Map(found.map((r) => [r.key, r.value]))).toEqual(
			new Map(odd.map((key, i) => [key, `v${i}`])),
		);
	});

	it("inJsonList and jsonRows take a lone surrogate as U+FFFD, as a text parameter does", async () => {
		const ctx = await createTestCtx({ dialect });
		// A client that cut a string in half: valid for JS and JSON.stringify,
		// refused by PostgreSQL's json.
		const cut = "corte \ud83e";
		const whole = "corte \ufffd";
		await ctx.db.insert(instanceSettings).values({ key: cut, value: "x" });
		const [stored] = await ctx.db.select().from(instanceSettings);
		expect(stored?.key).toBe(whole);
		await runTx(ctx, (tx) =>
			tx
				.update(instanceSettings)
				.set({ value: sql`j.value` })
				.from(
					jsonRows(
						tx,
						"j",
						[
							{ name: "key", type: "text" },
							{ name: "value", type: "text" },
						],
						[{ key: cut, value: `${cut} \udc00 fin` }],
					),
				)
				.where(sql`${instanceSettings.key} = j.key`),
		);
		const found = await ctx.db
			.select()
			.from(instanceSettings)
			.where(inJsonList(ctx.db, instanceSettings.key, [cut]));
		expect(found).toEqual([{ key: whole, value: `${whole} \ufffd fin` }]);
	});

	it("jsonRows: an UPDATE … FROM of 300 rows sets each row its own value", async () => {
		const ctx = await createTestCtx({ dialect });
		await putSettings(ctx, 320);
		const rows = keys(300).map((key, i) => ({ key, value: `new ${i}` }));
		const texts = new Set<string>();
		await runTx(ctx, async (tx) => {
			for (const batch of [rows.slice(0, 1), rows]) {
				const update = tx
					.update(instanceSettings)
					.set({ value: sql`j.value` })
					.from(
						jsonRows(
							tx,
							"j",
							[
								{ name: "key", type: "text" },
								{ name: "value", type: "text" },
							],
							batch,
						),
					)
					.where(sql`${instanceSettings.key} = j.key`);
				const { sql: text, params } = update.toSQL();
				texts.add(text);
				expect(params).toHaveLength(1);
				expect(isPreparable(text, params)).toBe(true);
				await update;
			}
		});
		expect(texts.size).toBe(1);
		const after = await ctx.db
			.select()
			.from(instanceSettings)
			.where(inJsonList(ctx.db, instanceSettings.key, keys(320)));
		const byKey = new Map(after.map((r) => [r.key, r.value]));
		expect(byKey.size).toBe(320);
		for (const [i, key] of keys(300).entries())
			expect(byKey.get(key)).toBe(`new ${i}`);
		// The rows the list did not name keep their value.
		for (const [i, key] of keys(20, 300).entries())
			expect(byKey.get(key)).toBe(`v${300 + i}`);
	});

	it("jsonRows: instants past 32 bits, decimals, text and null keep their type", async () => {
		const ctx = await createTestCtx({ dialect });
		const at = Date.now();
		const rows = [
			{ k: "a", at, n: 1.25, s: "uno", i: 7 },
			{ k: "b", at: at + 1, n: -0.5, s: null, i: null },
		];
		const got = await rowsRaw<{
			k: string;
			at: number | string;
			n: number | string;
			s: string | null;
			i: number | string | null;
		}>(
			ctx.db,
			sql`SELECT r.k, r.at, r.n, r.s, r.i FROM ${jsonRows(
				ctx.db,
				"r",
				[
					{ name: "k", type: "text" },
					{ name: "at", type: "int" },
					{ name: "n", type: "real" },
					{ name: "s", type: "text" },
					{ name: "i", type: "int" },
				],
				rows,
			)} ORDER BY r.k`,
		);
		expect(
			got.map((r) => ({
				k: r.k,
				at: Number(r.at),
				n: Number(r.n),
				s: r.s,
				i: r.i === null ? null : Number(r.i),
			})),
		).toEqual(rows);
	});

	it("jsonRows refuses a column name that is not a plain lower-case identifier", async () => {
		const ctx = await createTestCtx({ dialect });
		for (const name of ['a"b', "Upper", "1a", "a b", ""])
			expect(() =>
				jsonRows(ctx.db, "j", [{ name, type: "text" }], []),
			).toThrow();
		expect(() =>
			jsonRows(ctx.db, "j k", [{ name: "a", type: "text" }], []),
		).toThrow();
	});

	it("jsonText reads one key of a JSON text column", async () => {
		const ctx = await createTestCtx({ dialect });
		await runTx(ctx, (tx) =>
			execRaw(
				tx,
				sql`INSERT INTO instance_settings (key, value) VALUES ('a', ${JSON.stringify({ fieldId: "f1", userId: "u1" })}), ('b', ${JSON.stringify({ undoOf: "x" })})`,
			),
		);
		const rows = await ctx.db
			.select({
				key: instanceSettings.key,
				fieldId: jsonText(ctx.db, instanceSettings.value, "fieldId"),
				userId: jsonText(ctx.db, instanceSettings.value, "userId"),
			})
			.from(instanceSettings)
			.where(inJsonList(ctx.db, instanceSettings.key, ["a", "b"]))
			.orderBy(instanceSettings.key);
		expect(rows).toEqual([
			{ key: "a", fieldId: "f1", userId: "u1" },
			{ key: "b", fieldId: null, userId: null },
		]);
		expect(() => jsonText(ctx.db, instanceSettings.value, "a'b")).toThrow();
	});

	it("ancestorsOf walks a chain of 50 up to its root, and stops on a loop", async () => {
		const ctx = await createTestCtx({ dialect });
		const { workspace } = await seedSetup(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: workspace.id,
			key: "ANC",
		});
		const statusId = expectDefined(sts[0], "status").id;
		// t0 ← t1 ← … ← t49 (t49 is the deepest), and a loop x ↔ y.
		const chain: string[] = [];
		for (let i = 0; i < 50; i++) {
			const t = await seedTask(ctx, {
				projectId: project.id,
				statusId,
				parentId: chain[i - 1] ?? null,
				deletedAt: i === 10 ? TEST_EPOCH + 5 : null,
			});
			chain.push(t.id);
		}
		const x = await seedTask(ctx, { projectId: project.id, statusId });
		const y = await seedTask(ctx, {
			projectId: project.id,
			statusId,
			parentId: x.id,
		});
		await runTx(ctx, (tx) =>
			tx.update(tasks).set({ parentId: y.id }).where(eq(tasks.id, x.id)),
		);
		const deepest = expectDefined(chain[49], "t49");
		const up = await ancestorsOf(ctx.db, [deepest, "missing"]);
		expect(up.map((r) => r.id).sort()).toEqual([...chain].sort());
		const byId = new Map(up.map((r) => [r.id, r]));
		for (const [i, id] of chain.entries())
			expect(byId.get(id)).toEqual({
				id,
				parentId: chain[i - 1] ?? null,
				projectId: project.id,
				deletedAt: i === 10 ? TEST_EPOCH + 5 : null,
			});
		const loop = await ancestorsOf(ctx.db, [y.id]);
		expect(loop.map((r) => r.id).sort()).toEqual([x.id, y.id].sort());
		expect(await ancestorsOf(ctx.db, [])).toEqual([]);
		// Several starts, sharing ancestors: each row once.
		const shared = await ancestorsOf(ctx.db, [
			expectDefined(chain[3], "t3"),
			expectDefined(chain[5], "t5"),
		]);
		expect(shared.map((r) => r.id).sort()).toEqual(chain.slice(0, 6).sort());
	});
});

describe.runIf(testEngine() === "postgres")(
	"JSON sets on a real PostgreSQL",
	() => {
		it("lists of 1 to 50 ids on one connection never grow its prepared statements", async () => {
			const ctx = await createTestCtx({ dialect: "postgres" });
			const preparedOn = async (tx: unknown) =>
				(
					(await (tx as { execute(q: SQL): Promise<unknown> }).execute(
						sql`SELECT statement FROM pg_prepared_statements WHERE NOT from_sql`,
					)) as { statement: string }[]
				).map((r) => r.statement);
			const { counts, prepared, selectText } = await runTx(ctx, async (tx) => {
				const seen: number[] = [];
				let text = "";
				for (let n = 1; n <= 50; n++) {
					const select = tx
						.select({ key: instanceSettings.key })
						.from(instanceSettings)
						.where(inJsonList(tx, instanceSettings.key, keys(n)));
					text = select.toSQL().sql;
					await select;
					await rowsRaw(
						tx,
						sql`SELECT j.key FROM ${jsonRows(
							tx,
							"j",
							[{ name: "key", type: "text" }],
							keys(n).map((key) => ({ key })),
						)}`,
					);
					seen.push((await preparedOn(tx)).length);
				}
				return {
					counts: seen,
					prepared: await preparedOn(tx),
					selectText: text,
				};
			});
			// The first length prepared both; no later length added any.
			expect(new Set(counts).size).toBe(1);
			expect(prepared).toContain(selectText);
			expect(
				prepared.some((q) =>
					q.startsWith("SELECT j.key FROM jsonb_to_recordset($1::jsonb)"),
				),
			).toBe(true);
		});
	},
);
