import { OcicatError } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { createRateLimiter, createSlotLimiter } from "./rateLimit";

describe("createSlotLimiter", () => {
	const make = (slots = 1024) => {
		let now = 0;
		const limiter = createSlotLimiter({
			limit: 3,
			windowMs: 1000,
			slots,
			now: () => now,
		});
		return { limiter, tick: (ms: number) => (now += ms) };
	};

	it("allows up to the limit per key in a window, then says how long to wait", () => {
		const { limiter, tick } = make();
		for (let i = 0; i < 3; i++) limiter.hit("a");
		tick(400);
		try {
			limiter.hit("a");
			expect.unreachable();
		} catch (e) {
			expect((e as OcicatError).code).toBe("rate_limited");
			expect((e as OcicatError).details).toEqual({ retryAfterSeconds: 1 });
		}
		tick(600);
		limiter.hit("a");
	});

	it("never drops a live counter, however many other keys are counted", () => {
		const { limiter } = make(64);
		for (let i = 0; i < 3; i++) limiter.hit("victim");
		for (let i = 0; i < 10_000; i++)
			try {
				limiter.hit(`other${i}`);
			} catch {}
		expect(() => limiter.hit("victim")).toThrow(OcicatError);
	});

	it("forgive takes back one hit, within the window only", () => {
		const { limiter, tick } = make();
		for (let i = 0; i < 3; i++) limiter.hit("a");
		limiter.forgive("a");
		limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(OcicatError);
		limiter.forgive("never-hit");
		tick(1000);
		limiter.forgive("a"); // the window has ended: nothing to take back
		for (let i = 0; i < 3; i++) limiter.hit("a");
		expect(() => limiter.hit("a")).toThrow(OcicatError);
	});

	it("keys that share a slot share its counter: the limit only gets stricter", () => {
		const { limiter } = make(1);
		limiter.hit("a");
		limiter.hit("b");
		limiter.hit("c");
		expect(() => limiter.hit("d")).toThrow(OcicatError);
	});

	it("places keys with a secret of its own: a key that shares a slot in one limiter does not in another", () => {
		/** The first `max` keys of `keys` that share a slot with "victim". */
		const partners = (slots: number, keys: Iterable<string>, max = 3) => {
			const limiter = createSlotLimiter({ limit: 1, windowMs: 1000, slots });
			limiter.hit("victim");
			const found: string[] = [];
			for (const key of keys) {
				if (found.length >= max) break;
				try {
					limiter.hit(key);
					limiter.forgive(key);
				} catch {
					found.push(key);
				}
			}
			return found;
		};
		const candidates = function* () {
			for (let i = 0; i < 200_000; i++) yield `k${i}`;
		};
		// Three keys that share a slot with "victim" in one limiter...
		const first = partners(1024, candidates());
		expect(first).toHaveLength(3);
		// ...do not all share it in a new limiter (a restarted server), which
		// draws another secret: each does by chance only (1 in 1,024).
		expect(partners(1024, first).length).toBeLessThan(3);
	});
});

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

	it("a refused key past a full map does not walk the live windows", () => {
		/** A limiter full of live windows, and the time 5,000 new keys take to be refused. */
		const full = (maxKeys: number) => {
			const limiter = createRateLimiter({
				limit: 1,
				windowMs: 60_000,
				maxKeys,
				now: () => 0,
			});
			for (let i = 0; i < maxKeys; i++) limiter.hit(`k${i}`);
			return () => {
				let refused = 0;
				const started = performance.now();
				for (let i = 0; i < 5000; i++)
					try {
						limiter.hit(`new${i}`);
					} catch (e) {
						if (e instanceof OcicatError) refused++;
					}
				const took = performance.now() - started;
				expect(refused).toBe(5000);
				return took;
			};
		};
		const big = full(50_000);
		const small = full(10);
		// Compared with a map of 10 under the same load, best of three rounds:
		// walking 50,000 windows on each refusal costs thousands of times more,
		// stopping at the first live one costs about the same.
		let bigBest = Number.POSITIVE_INFINITY;
		let smallBest = Number.POSITIVE_INFINITY;
		for (let round = 0; round < 3; round++) {
			smallBest = Math.min(smallBest, small());
			bigBest = Math.min(bigBest, big());
		}
		expect(bigBest).toBeLessThan(5 * smallBest + 50);
	});

	describe("with networks (groupOf)", () => {
		/** Keys are `<network>/<n>`: the network is the part before the slash. */
		const make = (opts: { maxKeys: number; maxPerGroup: number }) => {
			let now = 0;
			const limiter = createRateLimiter({
				limit: 2,
				windowMs: 1000,
				groupOf: (key) => key.split("/")[0] ?? key,
				...opts,
				now: () => now,
			});
			return { limiter, tick: (ms: number) => (now += ms) };
		};

		it("refuses a network past its share of keys, and only that network", () => {
			const { limiter } = make({ maxKeys: 100, maxPerGroup: 3 });
			for (let i = 0; i < 3; i++) limiter.hit(`A/${i}`);
			expect(() => limiter.hit("A/3")).toThrow(OcicatError);
			limiter.hit("B/0");
			expect(limiter.size()).toBe(4);
		});

		it("one network cannot fill the map, so it cannot reset its own counter", () => {
			const { limiter } = make({ maxKeys: 10, maxPerGroup: 4 });
			limiter.hit("A/victim");
			limiter.hit("A/victim");
			expect(() => limiter.hit("A/victim")).toThrow(OcicatError);
			for (let i = 0; i < 1000; i++)
				try {
					limiter.hit(`A/${i}`);
				} catch {}
			expect(() => limiter.hit("A/victim")).toThrow(OcicatError);
		});

		it("a full map never refuses a new network: the largest network gives up its oldest window", () => {
			const { limiter, tick } = make({ maxKeys: 7, maxPerGroup: 3 });
			limiter.hit("L/1");
			limiter.hit("L/1"); // the legitimate network's counter is spent
			for (const net of ["A", "B"])
				for (let i = 0; i < 3; i++) {
					tick(1);
					limiter.hit(`${net}/${i}`);
				}
			expect(limiter.size()).toBe(7);
			// Full: a new network still gets in, and the windows of the networks
			// that hold the most keys make room, oldest first.
			limiter.hit("C/0");
			limiter.hit("D/0");
			expect(limiter.size()).toBe(7);
			expect(() => limiter.hit("L/1")).toThrow(OcicatError);
			limiter.hit("A/0"); // evicted: it starts again
			limiter.hit("A/0");
			expect(() => limiter.hit("A/0")).toThrow(OcicatError);
			limiter.hit("B/2");
			expect(() => limiter.hit("B/2")).toThrow(OcicatError);
		});

		it("with whenFull: admit, a network past its share passes uncounted", () => {
			let now = 0;
			const limiter = createRateLimiter({
				limit: 1,
				windowMs: 1000,
				maxPerGroup: 1,
				whenFull: "admit",
				groupOf: (key) => key.split("/")[0] ?? key,
				now: () => now,
			});
			limiter.hit("A/0");
			limiter.hit("A/1");
			limiter.hit("A/1");
			expect(limiter.size()).toBe(1);
			now = 1000;
			limiter.hit("A/1");
			expect(() => limiter.hit("A/1")).toThrow(OcicatError);
		});

		it("a per-call whenFull wins over the limiter's", () => {
			let now = 0;
			const limiter = createRateLimiter({
				limit: 1,
				windowMs: 1000,
				maxPerGroup: 1,
				whenFull: "admit",
				groupOf: (key) => key.split("/")[0] ?? key,
				now: () => now,
			});
			limiter.hit("A/0");
			limiter.hit("A/1");
			expect(() => limiter.hit("A/1", undefined, "refuse")).toThrow(
				OcicatError,
			);
			expect(limiter.size()).toBe(1);
			now = 1000;
			limiter.hit("A/1", undefined, "refuse");
			expect(() => limiter.hit("A/1")).toThrow(OcicatError);
		});

		it("an explicit group wins over groupOf, and clear and forgive keep the count of a network right", () => {
			const { limiter } = make({ maxKeys: 100, maxPerGroup: 2 });
			limiter.hit("acct1", "N");
			limiter.hit("acct2", "N");
			expect(() => limiter.hit("acct3", "N")).toThrow(OcicatError);
			limiter.clear("acct1");
			limiter.hit("acct3", "N");
			limiter.forgive("acct3");
			expect(() => limiter.hit("acct4", "N")).toThrow(OcicatError);
		});
	});
});
