import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ByteStream } from "@cactusdeck/pulso-core";
import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { describe, expect, it, vi } from "vitest";
import { filesUnder, tempDir } from "../testing";
import { chunks, fileStoreContract, testBody } from "./fileStoreContract";
import { createDiskFileStore } from "./files";

fileStoreContract("disk", async () =>
	createDiskFileStore(join(tempDir(), "files")),
);
fileStoreContract("memory", async () => (await createTestCtx()).files);

async function readAll(body: ByteStream | undefined) {
	const reader = body?.getReader();
	let total = 0;
	for (;;) {
		const part = await reader?.read();
		if (!part || part.done) return total;
		total += part.value?.byteLength ?? 0;
	}
}

const store = () => {
	const dir = join(tempDir(), "files");
	return { dir, files: createDiskFileStore(dir) };
};

describe("createDiskFileStore", () => {
	it("round-trips bytes under <first two chars>/<key>", async () => {
		const { dir, files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array([1, 2, 3]));
		expect(existsSync(join(dir, key.slice(0, 2), key))).toBe(true);
		expect(Array.from((await files.get(key)) ?? [])).toEqual([1, 2, 3]);
		await files.put(key, new Uint8Array([4]));
		expect(Array.from((await files.get(key)) ?? [])).toEqual([4]);
	});

	it("returns null for a key that is not there and deletes quietly", async () => {
		const { files } = store();
		const key = randomUUID();
		expect(await files.get(key)).toBeNull();
		await files.delete(key);
		await files.put(key, new Uint8Array([1]));
		await files.delete(key);
		expect(await files.get(key)).toBeNull();
	});

	it("leaves no temporary files behind", async () => {
		const { dir, files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array([1]));
		expect(readdirSync(join(dir, key.slice(0, 2)))).toEqual([key]);
	});

	it.each([
		"../x",
		"..%2Fx",
		"/etc/passwd",
		"a/b",
		"a\\b",
		"",
		"x",
		`${randomUUID()}/..`,
		`${randomUUID()}\u0000`,
		randomUUID().toUpperCase().replace("-", "/"),
	])("refuses the key %j in every operation", async (key) => {
		const { files } = store();
		await expect(files.put(key, new Uint8Array([1]))).rejects.toThrow();
		await expect(files.get(key)).rejects.toThrow();
		await expect(files.delete(key)).rejects.toThrow();
	});

	it("will not follow a shard directory that points outside the files directory", async () => {
		const { dir, files } = store();
		const outside = tempDir();
		const key = randomUUID();
		mkdirSync(dir, { recursive: true });
		symlinkSync(outside, join(dir, key.slice(0, 2)));
		await expect(files.put(key, new Uint8Array([1]))).rejects.toThrow();
		expect(readdirSync(outside)).toEqual([]);
		await expect(files.get(key)).rejects.toThrow();
		await expect(files.delete(key)).rejects.toThrow();
	});

	it("lists stored keys with their modification time, skipping temporary and foreign entries", async () => {
		const { dir, files } = store();
		const a = randomUUID();
		const b = randomUUID();
		await files.put(a, new Uint8Array([1]));
		await files.put(b, new Uint8Array([2]));
		const shard = join(dir, a.slice(0, 2));
		writeFileSync(join(shard, `${a}.${randomUUID()}.tmp`), "x");
		writeFileSync(join(shard, "notes.txt"), "x");
		mkdirSync(join(dir, "not-a-shard"), { recursive: true });
		writeFileSync(join(dir, "not-a-shard", randomUUID()), "x");
		const old = new Date(
			Math.floor(Date.now() / 1000) * 1000 - 3 * 24 * 3600 * 1000,
		);
		utimesSync(join(shard, a), old, old);

		const seen = new Map<string, number>();
		for await (const f of files.list("")) seen.set(f.key, f.modifiedAt);
		expect([...seen.keys()].sort()).toEqual([a, b].sort());
		expect(seen.get(a)).toBe(old.getTime());
		expect(Date.now() - (seen.get(b) ?? 0)).toBeLessThan(60_000);

		const some: string[] = [];
		for await (const f of files.list(a.slice(0, 4))) some.push(f.key);
		expect(some).toContain(a);
		expect(some.every((k) => k.startsWith(a.slice(0, 4)))).toBe(true);
	});

	it("lists nothing for an empty or missing directory, and does not follow a symlinked shard", async () => {
		const { dir, files } = store();
		const seen: string[] = [];
		for await (const f of files.list("")) seen.push(f.key);
		expect(seen).toEqual([]);
		const outside = tempDir();
		const key = randomUUID();
		writeFileSync(join(outside, key), "x");
		mkdirSync(dir, { recursive: true });
		symlinkSync(outside, join(dir, key.slice(0, 2)));
		for await (const f of files.list("")) seen.push(f.key);
		expect(seen).toEqual([]);
	});

	it("refuses to put when the disk would be left under minFreeBytes, and writes nothing", async () => {
		const dir = join(tempDir(), "files");
		const free = { bytes: 600 * 1024 * 1024 };
		const files = createDiskFileStore(dir, {
			freeBytes: async () => free.bytes,
		});
		const key = randomUUID();
		// 600 MiB free, 512 MiB floor: 100 MiB would not leave enough, 1 KiB does.
		await expect(
			files.put(key, { byteLength: 100 * 1024 * 1024 } as Uint8Array),
		).rejects.toMatchObject({
			code: "storage_full",
			text: {
				es: expect.stringContaining("se est\u00e1 quedando sin espacio"),
				en: expect.stringContaining("running out of disk space"),
			},
		});
		expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
		await files.put(key, new Uint8Array(1024));
		free.bytes = 100;
		await expect(
			files.put(randomUUID(), new Uint8Array(1)),
		).rejects.toMatchObject({ code: "storage_full" });
		// reading and deleting still work with a full disk
		expect(await files.get(key)).not.toBeNull();
		await files.delete(key);
	});

	it("honours a custom minFreeBytes", async () => {
		const files = createDiskFileStore(join(tempDir(), "files"), {
			minFreeBytes: 1000,
			freeBytes: async () => 1500,
		});
		await files.put(randomUUID(), new Uint8Array(400));
		await expect(
			files.put(randomUUID(), new Uint8Array(600)),
		).rejects.toMatchObject({ code: "storage_full" });
	});

	it("reads the real free space by default", async () => {
		const files = createDiskFileStore(join(tempDir(), "files"));
		await files.put(randomUUID(), new Uint8Array([1]));
	});

	it("closes the file when the reader cancels half way", async () => {
		const { files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array(5 * 1024 * 1024));
		const before = readdirSync("/dev/fd").length;
		for (let i = 0; i < 20; i++) {
			const got = await files.stream(key);
			const reader = got?.body.getReader();
			await reader?.read();
			await reader?.cancel();
		}
		await vi.waitFor(() =>
			expect(readdirSync("/dev/fd").length).toBeLessThanOrEqual(before + 1),
		);
	});

	it("fails open, warning once with the error code, when free space cannot be read", async () => {
		const warnings: string[] = [];
		const files = createDiskFileStore(join(tempDir(), "files"), {
			freeBytes: async () => {
				throw Object.assign(new Error("not supported"), { code: "ENOSYS" });
			},
			warn: (m) => warnings.push(m),
		});
		const a = randomUUID();
		await files.put(a, new Uint8Array([1]));
		await files.put(randomUUID(), new Uint8Array([2]));
		expect(Array.from((await files.get(a)) ?? [])).toEqual([1]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("ENOSYS");
	});

	it("putStream leaves no file at all, not even a .tmp, after any failure", async () => {
		const { dir, files } = store();
		const one = new Uint8Array(100).fill(1);
		const tries: Array<[ReturnType<typeof testBody>, number, number]> = [
			[testBody([one, one, one]), 250, 10_000],
			[testBody([one], "error"), 1000, 10_000],
			[testBody([one], "stall"), 1000, 30],
			[testBody([]), 1000, 10_000],
		];
		for (const [body, maxBytes, deadlineMs] of tries)
			await expect(
				files.putStream(randomUUID(), body.stream, { maxBytes, deadlineMs }),
			).rejects.toBeDefined();
		expect(filesUnder(dir)).toEqual([]);
		const ok = randomUUID();
		await files.putStream(ok, testBody([one]).stream, {
			maxBytes: 1000,
			deadlineMs: 10_000,
		});
		expect(filesUnder(dir)).toEqual([join(ok.slice(0, 2), ok)]);
	});

	it("putStream checks the free space at the start and every 8 MiB, and stops with storage_full when it runs out half way", async () => {
		const dir = join(tempDir(), "files");
		const MiB = 1024 * 1024;
		const readings = [600 * MiB, 600 * MiB, 100 * MiB];
		let asked = 0;
		const files = createDiskFileStore(dir, {
			freeBytes: async () => readings[asked++] ?? 0,
		});
		const body = testBody(chunks(new Uint8Array(25 * MiB), MiB));
		await expect(
			files.putStream(randomUUID(), body.stream, {
				maxBytes: 25 * MiB,
				deadlineMs: 10_000,
			}),
		).rejects.toMatchObject({
			code: "storage_full",
			text: { es: expect.stringContaining("se está quedando sin espacio") },
		});
		// At the start, after 8 MiB (enough), after 16 MiB (not enough).
		expect(asked).toBe(3);
		expect(body.pulled).toBe(16);
		expect(body.cancelled).toBe(true);
		expect(filesUnder(dir)).toEqual([]);
	});

	it("putStream refuses at once, without reading the body, when the disk is already under the floor", async () => {
		const dir = join(tempDir(), "files");
		const files = createDiskFileStore(dir, { freeBytes: async () => 1024 });
		const body = testBody([new Uint8Array([1])]);
		await expect(
			files.putStream(randomUUID(), body.stream, {
				maxBytes: 1000,
				deadlineMs: 10_000,
			}),
		).rejects.toMatchObject({ code: "storage_full" });
		expect(body.pulled).toBe(0);
		expect(body.cancelled).toBe(true);
		expect(filesUnder(dir)).toEqual([]);
	});

	it("holds no file open for a stream nobody reads (a HEAD request, a response dropped on an error)", async () => {
		const { files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array(64 * 1024));
		const before = readdirSync("/dev/fd").length;
		const unread = [];
		for (let i = 0; i < 20; i++) unread.push(await files.stream(key));
		expect(unread.every((s) => s?.size === 64 * 1024)).toBe(true);
		expect(readdirSync("/dev/fd").length).toBeLessThanOrEqual(before + 1);
	});

	it("closes the file once the stream has been read to the end", async () => {
		const { files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array(200 * 1024).fill(7));
		const before = readdirSync("/dev/fd").length;
		for (let i = 0; i < 20; i++) {
			const got = await files.stream(key);
			const reader = got?.body.getReader();
			let total = 0;
			for (;;) {
				const part = await reader?.read();
				if (!part || part.done) break;
				total += part.value?.byteLength ?? 0;
			}
			expect(total).toBe(200 * 1024);
		}
		await vi.waitFor(() =>
			expect(readdirSync("/dev/fd").length).toBeLessThanOrEqual(before + 1),
		);
	});

	it("ends the stream with an error, not other bytes, when the file is replaced or deleted before it is read", async () => {
		const { dir, files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array(10).fill(1));
		const replaced = await files.stream(key);
		await files.put(key, new Uint8Array(20).fill(2));
		await expect(readAll(replaced?.body)).rejects.toThrow();
		const deleted = await files.stream(key);
		rmSync(join(dir, key.slice(0, 2), key));
		await expect(readAll(deleted?.body)).rejects.toThrow();
	});

	it("streams as null, not an error, when the file is deleted before it is opened", async () => {
		const { dir, files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array([1]));
		rmSync(join(dir, key.slice(0, 2), key));
		expect(await files.stream(key)).toBeNull();
	});
});
