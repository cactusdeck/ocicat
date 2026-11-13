import { PulsoError } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { createTestCtx } from "../testing/harness";
import { instanceSettings } from "./schema";
import { runTx } from "./tx";

const keys = async (ctx: Awaited<ReturnType<typeof createTestCtx>>) =>
	(await ctx.db.select().from(instanceSettings)).map((r) => r.key);

describe("runTx", () => {
	it("runs overlapping transactions in order and both succeed", async () => {
		const ctx = await createTestCtx();
		const order: string[] = [];
		await Promise.all([
			runTx(ctx, async (tx) => {
				order.push("a:start");
				await tx.insert(instanceSettings).values({ key: "a", value: "1" });
				await new Promise((r) => setTimeout(r, 15));
				await tx.insert(instanceSettings).values({ key: "b", value: "1" });
				order.push("a:end");
			}),
			runTx(ctx, async (tx) => {
				order.push("c:start");
				await tx.insert(instanceSettings).values({ key: "c", value: "1" });
				order.push("c:end");
			}),
		]);
		expect(order).toEqual(["a:start", "a:end", "c:start", "c:end"]);
		expect((await keys(ctx)).sort()).toEqual(["a", "b", "c"]);
	});

	it("rolls back a throwing transaction, keeps the error, and the next still runs", async () => {
		const ctx = await createTestCtx();
		const boom = new PulsoError("conflict", "boom");
		const failing = runTx(ctx, async (tx) => {
			await tx.insert(instanceSettings).values({ key: "x", value: "1" });
			throw boom;
		});
		const next = runTx(ctx, async (tx) => {
			await tx.insert(instanceSettings).values({ key: "y", value: "1" });
			return "ok";
		});
		await expect(failing).rejects.toBe(boom);
		await expect(next).resolves.toBe("ok");
		expect(await keys(ctx)).toEqual(["y"]);
	});

	it("rejects nesting on a tx-scoped ctx with a clear error", async () => {
		const ctx = await createTestCtx();
		await expect(
			runTx(ctx, async (tx) => runTx({ ...ctx, db: tx }, async () => 1)),
		).rejects.toThrow(/cannot be nested/);
	});
});
