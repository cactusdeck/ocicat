import { PulsoError } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rateLimit";

describe("createRateLimiter", () => {
	it("allows up to the limit per key, then throws rate_limited", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 2,
			windowMs: 1000,
			now: () => now,
		});
		limiter.hit("a");
		limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(PulsoError);
		limiter.hit("b");
		now = 1001;
		limiter.hit("a");
	});

	it("reports how long to wait", () => {
		const limiter = createRateLimiter({
			limit: 1,
			windowMs: 1000,
			now: () => 0,
		});
		limiter.hit("a");
		try {
			limiter.hit("a");
			expect.unreachable();
		} catch (e) {
			expect((e as PulsoError).code).toBe("rate_limited");
			expect((e as PulsoError).details).toEqual({ retryAfterSeconds: 1 });
		}
	});

	it("check/record/clear count only recorded failures", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 2,
			windowMs: 1000,
			now: () => now,
		});
		for (let i = 0; i < 5; i++) limiter.check("a");
		limiter.record("a");
		limiter.record("a");
		expect(() => limiter.check("a")).toThrow(PulsoError);
		limiter.check("b");
		limiter.clear("a");
		limiter.check("a");
		limiter.record("a");
		limiter.record("a");
		now = 1001;
		limiter.check("a");
	});

	it("prunes expired entries so memory stays bounded", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 2,
			windowMs: 1000,
			now: () => now,
		});
		for (let i = 0; i < 100; i++) limiter.record(`k${i}`);
		expect(limiter.size()).toBe(100);
		now = 5000;
		limiter.record("fresh");
		expect(limiter.size()).toBe(1);
	});

	it("uses the Spanish retry message", () => {
		const limiter = createRateLimiter({
			limit: 1,
			windowMs: 1000,
			now: () => 0,
		});
		limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(
			"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
		);
	});
});
