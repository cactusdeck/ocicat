import { PulsoError, UNREADABLE } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { createTestCtx } from "../testing/harness";
import { instanceSettings } from "./schema";
import {
	afterCommitIdle,
	queueAfterCommit,
	queueLiveEvent,
	runTx,
	savepoint,
} from "./tx";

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

describe("savepoint", () => {
	const live = (workspaceId: string) => ({
		event: { type: "theme" as const, workspaceId, version: 1, at: 1 },
	});

	it("keeps what a savepoint announced and queued only when it succeeds", async () => {
		const ctx = await createTestCtx();
		const ran: string[] = [];
		await runTx(ctx, async (tx) => {
			await savepoint(tx, async (sp) => {
				await sp.insert(instanceSettings).values({ key: "kept", value: "1" });
				queueLiveEvent(sp, live("kept"));
				queueAfterCommit(sp, async () => void ran.push("kept"));
			});
			await savepoint(tx, async (sp) => {
				await sp.insert(instanceSettings).values({ key: "gone", value: "1" });
				queueLiveEvent(sp, live("gone"));
				queueAfterCommit(sp, async () => void ran.push("gone"));
				throw new Error("undo this part");
			}).catch(() => undefined);
		});
		await afterCommitIdle(ctx);
		expect(await keys(ctx)).toEqual(["kept"]);
		expect(
			ctx.published.map((e) =>
				e.event.type === "theme" ? e.event.workspaceId : null,
			),
		).toEqual(["kept"]);
		expect(ran).toEqual(["kept"]);
	});

	it("refuses a runTx on a ctx whose db is the savepoint", async () => {
		const ctx = await createTestCtx();
		await expect(
			runTx(ctx, (tx) =>
				savepoint(tx, async (sp) => runTx({ ...ctx, db: sp }, async () => 1)),
			),
		).rejects.toThrow(/cannot be nested/);
	});

	it("drops after-commit work when the whole transaction fails", async () => {
		const ctx = await createTestCtx();
		const ran: string[] = [];
		await runTx(ctx, async (tx) => {
			queueAfterCommit(tx, async () => void ran.push("x"));
			throw new Error("rolled back");
		}).catch(() => undefined);
		await afterCommitIdle(ctx);
		expect(ran).toEqual([]);
	});
});

describe("after-commit work that throws what cannot be read", () => {
	const poisoned = () => {
		const e = new Error("x");
		Object.defineProperty(e, "message", {
			get() {
				throw Object.create(null);
			},
		});
		return e;
	};

	it("is logged as unreadable; later work still runs and afterCommitIdle resolves", async () => {
		const ctx = await createTestCtx();
		const ran: string[] = [];
		await runTx(ctx, async (tx) => {
			queueAfterCommit(tx, async () => {
				throw poisoned();
			});
			queueAfterCommit(tx, async () => void ran.push("same"));
		});
		await runTx(ctx, async (tx) => {
			queueAfterCommit(tx, async () => void ran.push("next"));
		});
		await afterCommitIdle(ctx);
		expect(ran).toEqual(["same", "next"]);
		expect(ctx.warnings.some((w) => w.includes(UNREADABLE))).toBe(true);
	});

	it("a bus that throws what cannot be read is logged, and the commit stands", async () => {
		const ctx = await createTestCtx();
		ctx.bus.publish = () => {
			throw Object.create(null);
		};
		await runTx(ctx, async (tx) => {
			await tx.insert(instanceSettings).values({ key: "kept", value: "1" });
			queueLiveEvent(tx, {
				event: { type: "theme", workspaceId: "w", version: 1, at: 1 },
			});
		});
		expect(await keys(ctx)).toEqual(["kept"]);
		expect(ctx.warnings.some((w) => w.includes(UNREADABLE))).toBe(true);
	});
});
