import { OcicatError } from "@ocicat/shared";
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
		expect(() => limiter.hit("a")).toThrow(OcicatError);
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
			expect((e as OcicatError).code).toBe("rate_limited");
			expect((e as OcicatError).details).toEqual({ retryAfterSeconds: 1 });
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
		expect(() => limiter.hit("a")).toThrow(OcicatError);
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

	it("caps the number of keys: expired windows make room, a live one is never dropped", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 5,
			windowMs: 1000,
			maxKeys: 3,
			now: () => now,
		});
		for (let i = 0; i < 4; i++) limiter.hit("a"); // one hit left
		now = 10;
		limiter.hit("b");
		now = 20;
		limiter.hit("c");
		now = 30;
		// Full of live windows: the new key is refused until the oldest expires...
		try {
			limiter.hit("d");
			expect.unreachable();
		} catch (e) {
			expect((e as OcicatError).code).toBe("rate_limited");
			expect((e as OcicatError).details).toEqual({ retryAfterSeconds: 1 });
		}
		expect(limiter.size()).toBe(3);
		// ...and "a" kept its count: no amount of other keys resets it.
		for (let i = 0; i < 100; i++) expect(() => limiter.hit(`k${i}`)).toThrow();
		limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(OcicatError);
		now = 1005; // "a" (start 0) has expired: its slot is free again
		limiter.hit("e");
		expect(limiter.size()).toBe(3);
		for (let i = 0; i < 100; i++) {
			now += 7;
			try {
				limiter.hit(`m${i}`);
			} catch {}
			expect(limiter.size()).toBeLessThanOrEqual(3);
		}
	});

	it("with whenFull: admit, a new key past the cap passes untracked", () => {
		let now = 0;
		const limiter = createRateLimiter({
			limit: 1,
			windowMs: 1000,
			maxKeys: 2,
			whenFull: "admit",
			now: () => now,
		});
		limiter.hit("a");
		limiter.hit("b");
		limiter.hit("c");
		limiter.hit("c");
		expect(limiter.size()).toBe(2);
		expect(() => limiter.hit("a")).toThrow(OcicatError);
		now = 1000;
		limiter.hit("c");
		expect(() => limiter.hit("c")).toThrow(OcicatError);
	});

	it("forgive takes back one hit of a live window", () => {
		const limiter = createRateLimiter({
			limit: 2,
			windowMs: 1000,
			now: () => 0,
		});
		limiter.hit("a");
		limiter.hit("a");
		limiter.forgive("a");
		limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(OcicatError);
		limiter.forgive("unknown");
		expect(limiter.size()).toBe(1);
	});
});
