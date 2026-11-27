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
 * A request body as a stream: `parts` one chunk per pull, then `end` —
 * "close" (default), "error" (fails like a client that went away) or "stall"
 * (never ends). Says whether the reader cancelled it.
 */
export function testBody(
	parts: Uint8Array[],
	end: "close" | "error" | "stall" = "close",
) {
	let at = 0;
	let cancelled = false;
	let pulled = 0;
	const stream = new ReadableStream<Uint8Array>(
		{
			pull(c) {
				pulled++;
				const next = parts[at++];
				if (next) return c.enqueue(next);
				if (end === "close") c.close();
				else if (end === "error") c.error(new Error("client went away"));
				// "stall": never answers again
			},
			cancel() {
				cancelled = true;
			},
		},
		{ highWaterMark: 0 },
	);
	return {
		stream,
		get cancelled() {
			return cancelled;
		},
		/** Chunks handed to the reader so far. */
		get pulled() {
			return pulled;
		},
	};
}

/** `data` cut in chunks of `size` bytes (the first one `first` bytes, to split the head). */
export function chunks(data: Uint8Array, size: number, first = size) {
	const out: Uint8Array[] = [data.subarray(0, first)];
	for (let at = first; at < data.byteLength; at += size)
		out.push(data.subarray(at, at + size));
	return out.filter((c) => c.byteLength > 0);
}

const LONG = { maxBytes: 1_000_000, deadlineMs: 10_000 };

async function keys(files: FileStore): Promise<string[]> {
	const out: string[] = [];
	for await (const f of files.list("")) out.push(f.key);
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
	describe(`FileStore contract (putStream): ${name}`, () => {
		it("stores a body as it arrives and reports its size and first 16 bytes", async () => {
			const files = await make();
			const key = randomUUID();
			const data = new Uint8Array(300_000).map((_, i) => (i * 7) % 251);
			const body = testBody(chunks(data, 7_000, 5));
			const got = await files.putStream(key, body.stream, LONG);
			expect(got.size).toBe(data.byteLength);
			expect(Array.from(got.head)).toEqual(Array.from(data.subarray(0, 16)));
			expect(await files.get(key)).toEqual(data);
			const streamed = await files.stream(key);
			expect(streamed?.size).toBe(data.byteLength);
		});

		it("reports a shorter head for a file under 16 bytes, and replaces what was there", async () => {
			const files = await make();
			const key = randomUUID();
			await files.put(key, new Uint8Array(50).fill(9));
			const got = await files.putStream(
				key,
				testBody([new Uint8Array([1, 2]), new Uint8Array([3])]).stream,
				LONG,
			);
			expect(got).toEqual({ size: 3, head: new Uint8Array([1, 2, 3]) });
			expect(Array.from((await files.get(key)) ?? [])).toEqual([1, 2, 3]);
		});

		it("takes exactly maxBytes", async () => {
			const files = await make();
			const key = randomUUID();
			const data = new Uint8Array(1000).fill(1);
			const got = await files.putStream(
				key,
				testBody(chunks(data, 300)).stream,
				{
					maxBytes: 1000,
					deadlineMs: 10_000,
				},
			);
			expect(got.size).toBe(1000);
		});

		it("refuses one byte past maxBytes with too_large, cancels the body and stores nothing", async () => {
			const files = await make();
			const key = randomUUID();
			const body = testBody([
				...chunks(new Uint8Array(1001).fill(1), 300),
				new Uint8Array(300),
			]);
			await expect(
				files.putStream(key, body.stream, {
					maxBytes: 1000,
					deadlineMs: 10_000,
				}),
			).rejects.toMatchObject({ code: "too_large" });
			expect(body.cancelled).toBe(true);
			// Nothing past the chunk that crossed the limit was read.
			expect(body.pulled).toBe(4);
			expect(await files.get(key)).toBeNull();
			expect(await keys(files)).toEqual([]);
		});

		it("refuses an empty body with validation and stores nothing", async () => {
			const files = await make();
			const key = randomUUID();
			await expect(
				files.putStream(key, testBody([]).stream, LONG),
			).rejects.toMatchObject({ code: "validation" });
			expect(await files.get(key)).toBeNull();
			expect(await keys(files)).toEqual([]);
		});

		it("rejects with the body's own error when it fails half way, and stores nothing", async () => {
			const files = await make();
			const key = randomUUID();
			const body = testBody([new Uint8Array(100).fill(1)], "error");
			await expect(files.putStream(key, body.stream, LONG)).rejects.toThrow(
				"client went away",
			);
			expect(await files.get(key)).toBeNull();
			expect(await keys(files)).toEqual([]);
		});

		it("rejects with timeout when the body is not complete within deadlineMs, cancels it and stores nothing", async () => {
			const files = await make();
			const key = randomUUID();
			const body = testBody([new Uint8Array(100).fill(1)], "stall");
			const started = Date.now();
			await expect(
				files.putStream(key, body.stream, { maxBytes: 1000, deadlineMs: 50 }),
			).rejects.toMatchObject({ code: "timeout" });
			expect(Date.now() - started).toBeLessThan(2_000);
			expect(body.cancelled).toBe(true);
			expect(await files.get(key)).toBeNull();
			expect(await keys(files)).toEqual([]);
		});

		it.each(["../x", "a/b", "", `${randomUUID()}/..`])(
			"refuses the key %j without reading the body",
			async (key) => {
				const files = await make();
				const body = testBody([new Uint8Array([1])]);
				await expect(files.putStream(key, body.stream, LONG)).rejects.toThrow();
				expect(body.pulled).toBe(0);
			},
		);
	});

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

		it("keeps an extension's files under ext/<id>/<UUID>, listed by that prefix", async () => {
			const files = await make();
			const plain = randomUUID();
			const mine = `ext/sample/${randomUUID()}`;
			const theirs = `ext/otherx/${randomUUID()}`;
			for (const key of [plain, mine, theirs])
				await files.put(key, new Uint8Array([7]));
			expect(Array.from((await files.get(mine)) ?? [])).toEqual([7]);
			expect((await files.stream(mine))?.size).toBe(1);
			const got = await files.putStream(
				mine,
				testBody([new Uint8Array([1, 2])]).stream,
				LONG,
			);
			expect(got.size).toBe(2);
			const listed = async (prefix: string) => {
				const out: string[] = [];
				for await (const f of files.list(prefix)) out.push(f.key);
				return out.sort();
			};
			expect(await listed("")).toEqual([plain, mine, theirs].sort());
			expect(await listed("ext/sample/")).toEqual([mine]);
			expect(await listed("ext/")).toEqual([mine, theirs].sort());
			expect(await listed(plain.slice(0, 4))).toEqual([plain]);
			await files.delete(mine);
			expect(await files.get(mine)).toBeNull();
			expect(await listed("ext/sample/")).toEqual([]);
		});

		it.each([
			"../x",
			"a/b",
			"",
			"x",
			`${randomUUID()}/..`,
			`ext/${randomUUID()}`,
			`ext/Sample/${randomUUID()}`,
			`ext/other-x/${randomUUID()}`,
			`ext/sample/x`,
			`ext/../${randomUUID()}`,
			`ext/sample/../${randomUUID()}`,
			`ext/sample/${randomUUID()}/x`,
			`other/sample/${randomUUID()}`,
		])("refuses the key %j", async (key) => {
			const files = await make();
			await expect(files.put(key, new Uint8Array([1]))).rejects.toThrow();
			await expect(files.get(key)).rejects.toThrow();
			await expect(files.stream(key)).rejects.toThrow();
			await expect(files.delete(key)).rejects.toThrow();
		});
	});
}
