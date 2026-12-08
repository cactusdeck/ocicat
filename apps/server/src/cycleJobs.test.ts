import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { UNREADABLE } from "@cactusdeck/pulso-shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const roll = vi.hoisted(() => vi.fn());
vi.mock("@cactusdeck/pulso-core", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cactusdeck/pulso-core")>()),
	rollOverCycles: roll,
}));

import { startCycleJobs, todayIn } from "./cycleJobs";

const MIN = 60_000;

beforeEach(() => {
	vi.useFakeTimers();
	roll.mockReset();
	roll.mockResolvedValue({ closed: 0, carried: 0, created: 0 });
});
afterEach(() => {
	vi.useRealTimers();
});

const quiet = () => ({ log: vi.fn(), error: vi.fn() });

describe("todayIn", () => {
	it("is the calendar day in the zone, not in UTC", () => {
		// Guayaquil is UTC-5, with no daylight saving.
		const beforeMidnightThere = Date.UTC(2026, 10, 17, 4, 59, 59);
		expect(todayIn("America/Guayaquil", beforeMidnightThere)).toBe(
			"2026-11-16",
		);
		expect(todayIn("America/Guayaquil", beforeMidnightThere + 1000)).toBe(
			"2026-11-17",
		);
		expect(todayIn("UTC", beforeMidnightThere)).toBe("2026-11-17");
	});

	it("can be a day ahead of UTC and zero-pads month and day", () => {
		expect(todayIn("Pacific/Kiritimati", Date.UTC(2026, 0, 1, 12, 0))).toBe(
			"2026-01-02",
		);
		expect(todayIn("UTC", Date.UTC(2026, 2, 5, 0, 0))).toBe("2026-03-05");
	});
});

describe("startCycleJobs", () => {
	it("runs after 30 seconds, then every 15 minutes", async () => {
		const ctx = await createTestCtx();
		const jobs = startCycleJobs({ ctx, timeZone: "UTC", ...quiet() });
		await vi.advanceTimersByTimeAsync(30_000 - 1);
		expect(roll).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(roll).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(15 * MIN - 1);
		expect(roll).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(roll).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(15 * MIN);
		expect(roll).toHaveBeenCalledTimes(3);
		await jobs.stop();
	});

	it("passes today in the zone, from the context clock", async () => {
		const ctx = await createTestCtx(); // 2026-01-01T00:00:00Z
		const jobs = startCycleJobs({
			ctx,
			timeZone: "America/Guayaquil",
			...quiet(),
		});
		await jobs.runNow();
		expect(roll).toHaveBeenCalledWith(ctx, "2025-12-31");
		await jobs.stop();
	});

	it("never overlaps: a tick that finds a pass running is skipped", async () => {
		const ctx = await createTestCtx();
		let release!: () => void;
		roll.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ closed: 0, carried: 0, created: 0 });
				}),
		);
		const jobs = startCycleJobs({
			ctx,
			timeZone: "UTC",
			everyMs: 1000,
			firstDelayMs: 1000,
			...quiet(),
		});
		await vi.advanceTimersByTimeAsync(1000);
		await vi.advanceTimersByTimeAsync(3000);
		expect(roll).toHaveBeenCalledTimes(1);
		expect(await jobs.runNow()).toBe(false);
		release();
		await vi.advanceTimersByTimeAsync(1000);
		expect(roll).toHaveBeenCalledTimes(2);
		await jobs.stop();
	});

	it("logs only when something happened and survives a failing pass", async () => {
		const ctx = await createTestCtx();
		const out = quiet();
		roll
			.mockResolvedValueOnce({ closed: 0, carried: 0, created: 0 })
			.mockResolvedValueOnce({ closed: 2, carried: 5, created: 1 })
			.mockRejectedValueOnce(new Error("disco lleno"));
		const jobs = startCycleJobs({ ctx, timeZone: "UTC", ...out });
		await jobs.runNow();
		expect(out.log).not.toHaveBeenCalled();
		await jobs.runNow();
		expect(out.log).toHaveBeenCalledWith(
			"Cycles: 2 closed, 5 tasks carried over, 1 created",
		);
		await jobs.runNow();
		expect(out.error).toHaveBeenCalledWith(
			"Cycles: the rollover failed: disco lleno",
		);
		expect(await jobs.runNow()).toBe(true);
		await jobs.stop();
	});

	it("survives a pass that throws what cannot be read, and says so", async () => {
		const ctx = await createTestCtx();
		const out = quiet();
		const revoked = Proxy.revocable({}, {});
		revoked.revoke();
		roll
			.mockRejectedValueOnce(Object.create(null))
			.mockRejectedValueOnce(revoked.proxy);
		const jobs = startCycleJobs({ ctx, timeZone: "UTC", ...out });
		await expect(jobs.runNow()).resolves.toBe(true);
		await expect(jobs.runNow()).resolves.toBe(true);
		expect(out.error).toHaveBeenCalledTimes(2);
		expect(out.error).toHaveBeenCalledWith(
			`Cycles: the rollover failed: ${UNREADABLE}`,
		);
		expect(await jobs.runNow()).toBe(true);
		expect(roll).toHaveBeenCalledTimes(3);
		await jobs.stop();
	});

	it("stop() cancels the timers", async () => {
		const ctx = await createTestCtx();
		const jobs = startCycleJobs({ ctx, timeZone: "UTC", ...quiet() });
		await jobs.stop();
		await vi.advanceTimersByTimeAsync(60 * MIN);
		expect(roll).not.toHaveBeenCalled();
		expect(await jobs.runNow()).toBe(false);
	});
});
