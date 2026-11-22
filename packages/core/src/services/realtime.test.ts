import { type LiveEvent, parseServerMessage } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import { createTestCtx } from "../testing/harness";
import { announce, announceExt } from "./realtime";

const event = (n: number): LiveEvent => ({
	type: "project",
	op: "updated",
	workspaceId: "w",
	projectId: `p${n}`,
	actorId: null,
	at: n,
});

describe("announce / runTx", () => {
	it("publishes once, after the commit, in announcing order", async () => {
		const ctx = await createTestCtx();
		await runTx(ctx, async (tx) => {
			announce(tx, event(1));
			announce(tx, event(2), "someone");
			expect(ctx.published).toEqual([]);
		});
		expect(ctx.batches).toHaveLength(1);
		expect(ctx.published).toEqual([
			{ event: event(1) },
			{ event: event(2), to: "someone" },
		]);
	});

	it("two overlapping transactions publish in commit order", async () => {
		const ctx = await createTestCtx();
		await Promise.all([
			runTx(ctx, async (tx) => {
				announce(tx, event(1));
				await new Promise((r) => setTimeout(r, 15));
				announce(tx, event(2));
			}),
			runTx(ctx, async (tx) => {
				announce(tx, event(3));
			}),
		]);
		expect(ctx.published.map((i) => (i.event as { at: number }).at)).toEqual([
			1, 2, 3,
		]);
		expect(ctx.batches).toHaveLength(2);
	});

	it("announce outside a transaction throws and publishes nothing", async () => {
		const ctx = await createTestCtx();
		expect(() => announce(ctx.db as never, event(1))).toThrow(/runTx/);
		expect(ctx.published).toEqual([]);
	});

	it("publishes nothing when the callback throws", async () => {
		const ctx = await createTestCtx();
		await expect(
			runTx(ctx, async (tx) => {
				announce(tx, event(1));
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect(ctx.batches).toEqual([]);
	});

	it("publishes nothing when a later statement rolls the transaction back", async () => {
		const ctx = await createTestCtx();
		await expect(
			runTx(ctx, async (tx) => {
				announce(tx, event(1));
				await tx.insert(workspaces).values({ id: "x" } as never);
			}),
		).rejects.toThrow();
		expect(ctx.published).toEqual([]);
	});

	it("publishes nothing for a transaction that announced nothing", async () => {
		const ctx = await createTestCtx();
		await runTx(ctx, async () => undefined);
		expect(ctx.batches).toEqual([]);
	});

	it("delivers only once the data is visible to readers (after commit)", async () => {
		let probe: Promise<unknown[]> = Promise.resolve([]);
		const ctx = await createTestCtx({
			bus: {
				publish: () => {
					probe = ctx.db.select().from(workspaces);
				},
			},
		});
		await runTx(ctx, async (tx) => {
			await tx
				.insert(workspaces)
				.values({ id: "w1", slug: "w1", name: "W", createdAt: 0 });
			announce(tx, event(1));
		});
		expect(await probe).toHaveLength(1);
	});

	it("a publish that throws is logged and the service never notices", async () => {
		const ctx = await createTestCtx({
			bus: {
				publish: () => {
					throw new Error("hub down");
				},
			},
		});
		const out = await runTx(ctx, async (tx) => {
			announce(tx, event(1));
			return 42;
		});
		expect(out).toBe(42);
		expect(ctx.warnings).toHaveLength(1);
		expect(ctx.warnings[0]).toContain("hub down");
		// The queue keeps working afterwards.
		await expect(runTx(ctx, async () => 1)).resolves.toBe(1);
	});
});

describe("announceExt", () => {
	const ev = {
		ext: "sample",
		name: "notes",
		workspaceId: "w",
		projectId: "p",
		ids: ["n1", "n2"],
		at: 7,
	};

	it("publishes an ext event after the commit, ids only, that clients can parse", async () => {
		const ctx = await createTestCtx();
		await runTx(ctx, async (tx) => {
			announceExt(tx, { ...ev, body: "secreto" } as typeof ev);
			expect(ctx.published).toEqual([]);
		});
		const event = { type: "ext", ...ev };
		expect(ctx.published).toEqual([{ event }]);
		expect(
			parseServerMessage(JSON.stringify({ kind: "event", event })),
		).toEqual({ kind: "event", event });
	});

	it("can target one person", async () => {
		const ctx = await createTestCtx();
		await runTx(ctx, async (tx) => announceExt(tx, ev, "u1"));
		expect(ctx.published).toEqual([
			{ event: { type: "ext", ...ev }, to: "u1" },
		]);
	});

	it("publishes nothing when the transaction fails", async () => {
		const ctx = await createTestCtx();
		await expect(
			runTx(ctx, async (tx) => {
				announceExt(tx, ev);
				throw new Error("x");
			}),
		).rejects.toThrow("x");
		expect(ctx.published).toEqual([]);
	});

	it.each([
		["201 ids", { ids: Array.from({ length: 201 }, (_, i) => `n${i}`) }],
		["no workspace", { workspaceId: "" }],
		["a bad extension id", { ext: "No Vale" }],
	])("refuses an event with %s", async (_why, change) => {
		const ctx = await createTestCtx();
		await expect(
			runTx(ctx, async (tx) => announceExt(tx, { ...ev, ...change })),
		).rejects.toThrow();
		expect(ctx.published).toEqual([]);
	});
});
