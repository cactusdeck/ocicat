import { describe, expect, it } from "vitest";
import { createBytesCache } from "./brandCache";

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);

/** A reader that counts its calls and answers what `files` holds. */
function reader(files: Record<string, Uint8Array | null>) {
	const calls: string[] = [];
	return {
		calls,
		read: (key: string) => async () => {
			calls.push(key);
			return files[key] ?? null;
		},
	};
}

describe("createBytesCache: the bytes of immutable files, shared and capped", () => {
	it("reads a file once and hands the same bytes to every reader, also to those that came at once", async () => {
		const cache = createBytesCache(1000);
		const files = reader({ a: bytes(100) });
		const got = await Promise.all(
			Array.from({ length: 20 }, () => cache.load("a", files.read("a"))),
		);
		expect(files.calls).toEqual(["a"]);
		for (const one of got) expect(one).toBe(got[0]);
		expect(await cache.load("a", files.read("a"))).toBe(got[0]);
		expect(files.calls).toEqual(["a"]);
		expect(cache.size()).toBe(100);
	});

	it("drops the least recently used file to stay under its cap", async () => {
		const cache = createBytesCache(250);
		const files = reader({ a: bytes(100), b: bytes(100), c: bytes(100) });
		await cache.load("a", files.read("a"));
		await cache.load("b", files.read("b"));
		await cache.load("a", files.read("a")); // a is now the most recent
		await cache.load("c", files.read("c")); // b goes
		expect(cache.size()).toBe(200);
		await cache.load("a", files.read("a"));
		await cache.load("b", files.read("b"));
		expect(files.calls).toEqual(["a", "b", "c", "b"]);
	});

	it("does not keep a file larger than the cap, a missing file or a failed read", async () => {
		const cache = createBytesCache(50);
		const files = reader({ big: bytes(100), gone: null });
		expect(await cache.load("big", files.read("big"))).toHaveLength(100);
		expect(await cache.load("gone", files.read("gone"))).toBeNull();
		expect(cache.size()).toBe(0);
		await cache.load("big", files.read("big"));
		await cache.load("gone", files.read("gone"));
		expect(files.calls).toEqual(["big", "gone", "big", "gone"]);

		let fail = true;
		const flaky = async () => {
			if (fail) throw new Error("disk");
			return bytes(10);
		};
		await expect(cache.load("f", flaky)).rejects.toThrow("disk");
		fail = false;
		expect(await cache.load("f", flaky)).toHaveLength(10);
	});
});
