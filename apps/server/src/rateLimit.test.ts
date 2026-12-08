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

	it("clear forgets a key", () => {
		const limiter = createRateLimiter({
			limit: 1,
			windowMs: 1000,
			now: () => 0,
		});
		limiter.hit("a");
		limiter.clear("a");
		limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(PulsoError);
	});

	it("prunes expired entries so memory stays bounded", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 2,
			windowMs: 1000,
			now: () => now,
		});
		for (let i = 0; i < 100; i++) limiter.hit(`k${i}`);
		expect(limiter.size()).toBe(100);
		now = 5000;
		limiter.hit("fresh");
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
			expect.objectContaining({
				text: expect.objectContaining({
					es: "Demasiados intentos. Vuelve a intentarlo en unos minutos.",
				}),
			}),
		);
	});

	it("caps the number of keys: expired first, then the oldest", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 5,
			windowMs: 1000,
			maxKeys: 3,
			now: () => now,
		});
		limiter.hit("a");
		now = 10;
		limiter.hit("b");
		now = 20;
		limiter.hit("c");
		now = 30;
		limiter.hit("d"); // full, nothing expired: evicts the oldest ("a")
		expect(limiter.size()).toBe(3);
		for (let i = 0; i < 4; i++) limiter.hit("a"); // "a" restarted fresh
		now = 1015; // "b" (start 10) is expired, "c"/"d"/"a" are not
		limiter.hit("e");
		expect(limiter.size()).toBe(3);
		for (let i = 0; i < 100; i++) {
			now += 1;
			limiter.hit(`k${i}`);
			expect(limiter.size()).toBeLessThanOrEqual(3);
		}
	});
});
