import { mailOutbox, runTx, users } from "@cactusdeck/pulso-core";
import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type JobStep,
	runMaintenance,
	startJobs,
	UNREAD_NOTICE_AGE_MS,
	WEBHOOK_DELIVERY_AGE_MS,
} from "./jobs";

const MIN = 60_000;
const HOUR = 60 * MIN;

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const quiet = () => ({ log: vi.fn(), error: vi.fn() });

describe("startJobs", () => {
	it("runs after 1 minute, then every 6 hours, in order, one line per run", async () => {
		const ctx = await createTestCtx();
		const order: string[] = [];
		const steps: JobStep[] = [
			{
				name: "a",
				run: async () => {
					order.push("a");
					return "a: 1";
				},
			},
			{
				name: "b",
				run: async () => {
					order.push("b");
					return "b: 2";
				},
			},
		];
		const out = quiet();
		const jobs = startJobs({ ctx, steps, ...out });
		await vi.advanceTimersByTimeAsync(MIN - 1);
		expect(order).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(order).toEqual(["a", "b"]);
		expect(out.log).toHaveBeenCalledTimes(1);
		expect(out.log.mock.calls[0]?.[0]).toBe("Mantenimiento: a: 1; b: 2");
		await vi.advanceTimersByTimeAsync(6 * HOUR);
		expect(order).toEqual(["a", "b", "a", "b"]);
		await jobs.stop();
	});

	it("asks a steps function again on every sweep (an extension's steps come and go)", async () => {
		const ctx = await createTestCtx();
		let extra: JobStep[] = [];
		const steps = () => [{ name: "a", run: async () => "a" }, ...extra];
		const out = quiet();
		const jobs = startJobs({ ctx, steps, ...out });
		expect(await jobs.runNow()).toBe(true);
		extra = [{ name: "b", run: async () => "b" }];
		expect(await jobs.runNow()).toBe(true);
		extra = [];
		expect(await jobs.runNow()).toBe(true);
		expect(out.log.mock.calls.map((c) => c[0])).toEqual([
			"Mantenimiento: a",
			"Mantenimiento: a; b",
			"Mantenimiento: a",
		]);
		await jobs.stop();
	});

	it("never runs two sweeps at once: a tick that finds one running is skipped", async () => {
		const ctx = await createTestCtx();
		const gate = deferred();
		let started = 0;
		let live = 0;
		let peak = 0;
		const steps: JobStep[] = [
			{
				name: "slow",
				run: async () => {
					started += 1;
					live += 1;
					peak = Math.max(peak, live);
					await gate.promise;
					live -= 1;
					return "slow";
				},
			},
		];
		const jobs = startJobs({ ctx, steps, ...quiet() });
		await vi.advanceTimersByTimeAsync(MIN);
		await vi.advanceTimersByTimeAsync(12 * HOUR);
		expect(started).toBe(1);
		expect(await jobs.runNow()).toBe(false);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(await jobs.runNow()).toBe(true);
		expect(started).toBe(2);
		expect(peak).toBe(1);
		await jobs.stop();
	});

	it("keeps going when a step fails, and says so", async () => {
		const ctx = await createTestCtx();
		const ran: string[] = [];
		const steps: JobStep[] = [
			{
				name: "bad",
				run: async () => {
					throw new Error("boom");
				},
			},
			{
				name: "good",
				run: async () => {
					ran.push("good");
					return "good: 1";
				},
			},
		];
		const out = quiet();
		const jobs = startJobs({ ctx, steps, ...out });
		await jobs.runNow();
		expect(ran).toEqual(["good"]);
		expect(out.error).toHaveBeenCalledTimes(1);
		expect(String(out.error.mock.calls[0]?.[0])).toContain("bad");
		expect(out.log.mock.calls[0]?.[0]).toContain("good: 1");
		await jobs.stop();
	});

	it("stop() cancels the timers and waits for the running sweep without starting its next step", async () => {
		const ctx = await createTestCtx();
		const gate = deferred();
		const ran: string[] = [];
		const steps: JobStep[] = [
			{
				name: "first",
				run: async () => {
					ran.push("first");
					await gate.promise;
					return "first";
				},
			},
			{
				name: "second",
				run: async () => {
					ran.push("second");
					return "second";
				},
			},
		];
		const jobs = startJobs({ ctx, steps, ...quiet() });
		await vi.advanceTimersByTimeAsync(MIN);
		let stopped = false;
		const stopping = jobs.stop().then(() => {
			stopped = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);
		gate.resolve();
		await stopping;
		expect(ran).toEqual(["first"]);
		await vi.advanceTimersByTimeAsync(24 * HOUR);
		expect(ran).toEqual(["first"]);
		expect(await jobs.runNow()).toBe(false);
	});

	it("stop() before the first run means it never runs, and timers do not keep the process alive", async () => {
		const ctx = await createTestCtx();
		const run = vi.fn(async () => "x");
		const unref = vi.spyOn(globalThis, "setTimeout");
		const jobs = startJobs({ ctx, steps: [{ name: "x", run }], ...quiet() });
		const timers = unref.mock.results
			.map((r) => r.value as { hasRef?: () => boolean })
			.filter((t) => typeof t?.hasRef === "function");
		expect(timers.length).toBeGreaterThan(0);
		for (const t of timers) expect(t.hasRef?.()).toBe(false);
		await jobs.stop();
		await vi.advanceTimersByTimeAsync(24 * HOUR);
		expect(run).not.toHaveBeenCalled();
	});
});

describe("runMaintenance", () => {
	it("unread notices go after a year", () => {
		expect(UNREAD_NOTICE_AGE_MS).toBe(365 * 24 * HOUR);
	});

	it("finished webhook deliveries are kept a week", () => {
		expect(WEBHOOK_DELIVERY_AGE_MS).toBe(7 * 24 * HOUR);
	});

	it("sweeps with the real services and reports one line", async () => {
		const ctx = await createTestCtx();
		const line = await runMaintenance(ctx);
		expect(line).toMatch(/tareas/);
		expect(line).toMatch(/archivos/);
		expect(line).toMatch(/avisos antiguos/);
		expect(line).toMatch(/sesiones/);
		expect(line).toMatch(/entregas de webhook/);
		expect(line).toMatch(/correos antiguos/);
		expect(line).not.toContain("\n");
	});

	it("drops finished mail older than 14 days from the outbox", async () => {
		const ctx = await createTestCtx();
		const id = ctx.newId();
		await runTx(ctx, async (tx) => {
			await tx.insert(users).values({
				id,
				kind: "person",
				email: "a@x.co",
				name: "A",
				locale: "es",
				theme: "system",
				isInstanceAdmin: false,
				createdAt: ctx.now(),
			});
			for (const status of ["sent", "pending"] as const)
				await tx.insert(mailOutbox).values({
					id: ctx.newId(),
					userId: id,
					kind: "notice",
					refs: "[]",
					sendAfter: ctx.now(),
					status,
					createdAt: ctx.now(),
				});
		});
		ctx.advance(15 * 24 * HOUR);
		expect(await runMaintenance(ctx)).toContain("1 correos antiguos");
		const left = await ctx.db.select().from(mailOutbox);
		expect(left.map((r) => r.status)).toEqual(["pending"]);
	});
});
