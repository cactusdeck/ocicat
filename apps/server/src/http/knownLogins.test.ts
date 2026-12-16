import { describe, expect, it } from "vitest";
import { createKnownLogins } from "./knownLogins";

describe("createKnownLogins", () => {
	it("knows a network for ttlMs after the last success", () => {
		let now = 0;
		const known = createKnownLogins({ ttlMs: 100, now: () => now });
		expect(known.knows("a", "n1")).toBe(false);
		known.remember("a", "n1");
		now = 100;
		expect(known.knows("a", "n1")).toBe(true);
		expect(known.knows("a", "n2")).toBe(false);
		expect(known.knows("b", "n1")).toBe(false);
		now = 101;
		expect(known.knows("a", "n1")).toBe(false);
		expect(known.size()).toBe(0);
	});

	it("holds at most maxKeys pairs, forgetting the least recently used", () => {
		const known = createKnownLogins({ ttlMs: 1000, maxKeys: 2, now: () => 0 });
		known.remember("a", "n");
		known.remember("b", "n");
		known.remember("a", "n");
		known.remember("c", "n");
		expect(known.size()).toBe(2);
		expect(known.knows("a", "n")).toBe(true);
		expect(known.knows("b", "n")).toBe(false);
		expect(known.knows("c", "n")).toBe(true);
	});
});
