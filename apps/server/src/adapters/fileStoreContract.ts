import { randomUUID } from "node:crypto";
import type { FileStore } from "@cactusdeck/pulso-core";
import { describe, expect, it } from "vitest";

async function readAll(stream: {
	getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> };
}): Promise<Uint8Array> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) chunks.push(value);
	}
	const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.byteLength;
	}
	return out;
}

/**
 * Behaviour every `FileStore` must share (disk, memory, and whatever comes
 * next). `make` returns a fresh, empty store each time.
 */
export function fileStoreContract(
	name: string,
	make: () => Promise<FileStore>,
): void {
	describe(`FileStore contract: ${name}`, () => {
		it("round-trips bytes and overwrites", async () => {
			const files = await make();
			const key = randomUUID();
			await files.put(key, new Uint8Array([1, 2, 3]));
			expect(Array.from((await files.get(key)) ?? [])).toEqual([1, 2, 3]);
			await files.put(key, new Uint8Array([4]));
			expect(Array.from((await files.get(key)) ?? [])).toEqual([4]);
		});

		it("streams the same bytes it stores, with the size", async () => {
			const files = await make();
			const key = randomUUID();
			const data = new Uint8Array(300_000).map((_, i) => i % 251);
			await files.put(key, data);
			const got = await files.stream(key);
			expect(got?.size).toBe(data.byteLength);
			expect(got && (await readAll(got.body))).toEqual(data);
		});

		it("streams an empty file", async () => {
			const files = await make();
			const key = randomUUID();
			await files.put(key, new Uint8Array(0));
			const got = await files.stream(key);
			expect(got?.size).toBe(0);
			expect(got && (await readAll(got.body)).byteLength).toBe(0);
		});

		it("returns null from get and stream for a key that is not there", async () => {
			const files = await make();
			const key = randomUUID();
			expect(await files.get(key)).toBeNull();
			expect(await files.stream(key)).toBeNull();
		});

		it("deletes quietly, also what is not there", async () => {
			const files = await make();
			const key = randomUUID();
			await files.delete(key);
			await files.put(key, new Uint8Array([1]));
			await files.delete(key);
			expect(await files.get(key)).toBeNull();
			expect(await files.stream(key)).toBeNull();
		});

		it("lists keys by prefix", async () => {
			const files = await make();
			const a = randomUUID();
			const b = randomUUID();
			await files.put(a, new Uint8Array([1]));
			await files.put(b, new Uint8Array([2]));
			const all: string[] = [];
			for await (const f of files.list("")) all.push(f.key);
			expect(all.sort()).toEqual([a, b].sort());
			const some: string[] = [];
			for await (const f of files.list(a.slice(0, 8))) some.push(f.key);
			expect(some).toContain(a);
			expect(some.every((k) => k.startsWith(a.slice(0, 8)))).toBe(true);
			const none: string[] = [];
			for await (const f of files.list("zzzz")) none.push(f.key);
			expect(none).toEqual([]);
		});

		it.each(["../x", "a/b", "", "x", `${randomUUID()}/..`])(
			"refuses the key %j",
			async (key) => {
				const files = await make();
				await expect(files.put(key, new Uint8Array([1]))).rejects.toThrow();
				await expect(files.get(key)).rejects.toThrow();
				await expect(files.stream(key)).rejects.toThrow();
				await expect(files.delete(key)).rejects.toThrow();
			},
		);
	});
}
