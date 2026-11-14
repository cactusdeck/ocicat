import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import { createTestCtx } from "../testing/harness";
import { announce } from "./realtime";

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
