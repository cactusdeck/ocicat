import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { S3Config } from "../config";
import { filesUnder, tempDir } from "../testing";
import { startFakeS3 } from "../testing/fakeS3";
import { chunks, fileStoreContract, testBody } from "./fileStoreContract";
import { checkS3Storage, createS3FileStore, prepareTempDir } from "./s3Files";

const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const base = {
	bucket: "ocicat-files",
	region: "eu-west-1",
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: SECRET,
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});

async function fake(pageSize?: number, overrides: Partial<S3Config> = {}) {
	const s3 = await startFakeS3({ ...base, pageSize });
	closers.push(() => s3.close());
	const cfg: S3Config = {
		...base,
		endpoint: s3.endpoint,
		prefix: "ocicat/",
		pathStyle: true,
		...overrides,
	};
	return { s3, cfg };
}

/** A store whose temporary files go to a fresh directory. */
const s3Store = (
	cfg: S3Config,
	fetchImpl?: typeof fetch,
	dir: string = tempDir(),
) =>
	createS3FileStore(cfg, {
		tempDir: dir,
		...(fetchImpl ? { fetch: fetchImpl } : {}),
	});

fileStoreContract("S3 (fake server)", async () => {
	const { cfg } = await fake(2);
	return s3Store(cfg);
});

const collect = async (
	it: AsyncIterable<{ key: string; modifiedAt: number }>,
) => {
	const out: Array<{ key: string; modifiedAt: number }> = [];
	for await (const f of it) out.push(f);
	return out;
};

/** A local port nobody listens on. */
async function closedPort(): Promise<number> {
	const s = createServer();
	await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
	const { port } = s.address() as AddressInfo;
	await new Promise((r) => s.close(r));
	return port;
}

describe("createS3FileStore", () => {
	it("stores under <prefix><key> in path style, signed with SigV4", async () => {
		const { s3, cfg } = await fake();
		const files = s3Store(cfg);
		const key = randomUUID();
		await files.put(key, new Uint8Array([1, 2, 3]));
		expect(s3.objects.has(`ocicat/${key}`)).toBe(true);
		await files.get(key);
		await files.delete(key);
		expect(s3.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
			`PUT /ocicat-files/ocicat/${key}`,
			`GET /ocicat-files/ocicat/${key}`,
			`DELETE /ocicat-files/ocicat/${key}`,
		]);
		for (const r of s3.requests)
			expect(r.authorization).toMatch(
				/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/,
			);
	});

	it("is refused by the server when the secret is wrong (the fake checks the signature)", async () => {
		const { cfg } = await fake();
		const files = s3Store({ ...cfg, secretAccessKey: "other" });
		await expect(files.put(randomUUID(), new Uint8Array([1]))).rejects.toThrow(
			/403/,
		);
	});

	it("builds the URL for path style and for virtual-host style", async () => {
		const seen: Array<{ url: string; auth: string | null; method: string }> =
			[];
		const record = async (input: Request | string | URL) => {
			const req = input as Request;
			seen.push({
				url: req.url,
				auth: req.headers.get("authorization"),
				method: req.method,
			});
			return new Response(
				req.method === "GET" && new URL(req.url).searchParams.has("list-type")
					? "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"
					: "",
				{ status: req.method === "DELETE" ? 204 : 200 },
			);
		};
		const key = randomUUID();
		const common = {
			...base,
			endpoint: "https://s3.eu-west-1.amazonaws.com",
			prefix: "team/ñ x/",
		};
		const virtual = s3Store(
			{ ...common, pathStyle: false },
			record as typeof fetch,
		);
		await virtual.put(key, new Uint8Array([1]));
		await collect(virtual.list(""));
		const path = s3Store(
			{ ...common, pathStyle: true },
			record as typeof fetch,
		);
		await path.put(key, new Uint8Array([1]));
		await collect(path.list("ab"));
		const enc = "team/%C3%B1%20x";
		expect(seen.map((s) => s.url)).toEqual([
			`https://ocicat-files.s3.eu-west-1.amazonaws.com/${enc}/${key}`,
			`https://ocicat-files.s3.eu-west-1.amazonaws.com/?list-type=2&prefix=${encodeURIComponent("team/ñ x/")}`,
			`https://s3.eu-west-1.amazonaws.com/ocicat-files/${enc}/${key}`,
			`https://s3.eu-west-1.amazonaws.com/ocicat-files?list-type=2&prefix=${encodeURIComponent("team/ñ x/ab")}`,
		]);
		for (const s of seen)
			expect(s.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
	});

	it("lists two pages with continuation tokens, only UUID keys under the prefix, with modifiedAt", async () => {
		const { s3, cfg } = await fake(2);
		const files = s3Store(cfg);
		const keys = [
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
		for (const k of keys) await files.put(k, new Uint8Array([1]));
		const modified = new Date("2026-01-02T03:04:05.000Z");
		const stale = s3.objects.get(`ocicat/${keys[0]}`);
		if (stale) stale.modified = modified;
		// foreign things: other prefix, not a UUID, nested, the boot probe
		for (const k of [
			`other/${randomUUID()}`,
			"ocicat/notes.txt",
			`ocicat/sub/${randomUUID()}`,
			`ocicat/ocicat-check-${randomUUID()}`,
			`ocicat/${randomUUID().toUpperCase()}`,
		])
			s3.objects.set(k, { data: Buffer.from("x"), modified: new Date() });
		s3.requests.length = 0;
		const listed = await collect(files.list(""));
		expect(listed.map((f) => f.key).sort()).toEqual([...keys].sort());
		expect(listed.find((f) => f.key === keys[0])?.modifiedAt).toBe(
			modified.getTime(),
		);
		const pages = s3.requests.filter((r) => r.url.includes("list-type=2"));
		// 5 keys + 4 foreign objects under ocicat/, two per page.
		expect(pages).toHaveLength(5);
		expect(pages[0]?.url).not.toContain("continuation-token");
		expect(pages[1]?.url).toContain("continuation-token=");
	});

	it("with onePage, lists only the first page: one request, never the whole bucket", async () => {
		const { s3, cfg } = await fake(2);
		const files = s3Store(cfg);
		for (let i = 0; i < 5; i++)
			await files.put(randomUUID(), new Uint8Array([1]));
		s3.requests.length = 0;
		const listed = await collect(files.list("", { onePage: true }));
		expect(listed).toHaveLength(2);
		const pages = s3.requests.filter((r) => r.url.includes("list-type=2"));
		expect(pages).toHaveLength(1);
	});

	it("returns null for 404 and fails on any other status with a one-line error that holds no secret", async () => {
		const { s3, cfg } = await fake();
		const files = s3Store(cfg);
		expect(await files.get(randomUUID())).toBeNull();
		s3.failWith(403);
		const errors: Error[] = [];
		for (const op of [
			() => files.put(randomUUID(), new Uint8Array([1])),
			() => files.get(randomUUID()),
			() => files.stream(randomUUID()),
			() => files.delete(randomUUID()),
			() => collect(files.list("")),
		])
			errors.push(
				await op().then(
					() => new Error("no error"),
					(e: Error) => e,
				),
			);
		for (const e of errors) {
			expect(e.message).toMatch(/403.*AccessDenied/);
			expect(e.message).not.toContain("\n");
			expect(e.message).not.toContain(SECRET);
			expect(e.message).not.toMatch(/[0-9a-f]{64}/);
			expect(JSON.stringify(e, Object.getOwnPropertyNames(e))).not.toContain(
				SECRET,
			);
		}
		s3.failWith(500);
		await expect(files.get(randomUUID())).rejects.toThrow(/500/);
	});

	it("does not leak the secret when the connection fails", async () => {
		const files = s3Store({
			...base,
			endpoint: `http://127.0.0.1:${await closedPort()}`,
			prefix: "ocicat/",
			pathStyle: true,
		});
		const e = await files.put(randomUUID(), new Uint8Array([1])).then(
			() => new Error("no error"),
			(x: Error) => x,
		);
		expect(e.message).toContain("ECONNREFUSED");
		expect(e.message).not.toContain(SECRET);
		expect(e.message).not.toContain("\n");
	});

	it("streams a large object without reading it all: cancelling stops the server", async () => {
		const { s3, cfg } = await fake();
		const files = s3Store(cfg);
		const key = randomUUID();
		const total = 96 * 1024 * 1024;
		s3.objects.set(`ocicat/${key}`, {
			data: Buffer.alloc(total, 7),
			modified: new Date(),
		});
		const got = await files.stream(key);
		expect(got?.size).toBe(total);
		const reader = got?.body.getReader();
		const first = await reader?.read();
		expect(first?.value?.byteLength).toBeGreaterThan(0);
		await reader?.cancel();
		await new Promise((r) => setTimeout(r, 200));
		expect(s3.lastBodyBytesSent).toBeLessThan(total / 2);
	});
});

describe("createS3FileStore putStream", () => {
	const LONG = { maxBytes: 1_000_000, deadlineMs: 10_000 };

	it("sends one streamed PUT with UNSIGNED-PAYLOAD and the exact Content-Length, through a temporary file it removes", async () => {
		const { s3, cfg } = await fake();
		const temp = tempDir();
		const files = s3Store(cfg, undefined, temp);
		const key = randomUUID();
		const data = new Uint8Array(200_000).map((_, i) => i % 253);
		const got = await files.putStream(
			key,
			testBody(chunks(data, 16_000, 3)).stream,
			LONG,
		);
		expect(got.size).toBe(data.byteLength);
		expect(Array.from(got.head)).toEqual(Array.from(data.subarray(0, 16)));
		const puts = s3.requests.filter((r) => r.method === "PUT");
		expect(puts).toHaveLength(1);
		expect(puts[0]).toMatchObject({
			url: `/ocicat-files/ocicat/${key}`,
			contentSha256: "UNSIGNED-PAYLOAD",
			contentLength: String(data.byteLength),
			chunked: false,
			bodyBytes: data.byteLength,
		});
		expect(new Uint8Array(s3.objects.get(`ocicat/${key}`)?.data ?? [])).toEqual(
			data,
		);
		expect(filesUnder(temp)).toEqual([]);
	});

	it("never calls S3 for a body it refuses, and leaves no temporary file", async () => {
		const { s3, cfg } = await fake();
		const temp = tempDir();
		const files = s3Store(cfg, undefined, temp);
		const one = new Uint8Array(100).fill(1);
		await expect(
			files.putStream(randomUUID(), testBody([one, one]).stream, {
				maxBytes: 150,
				deadlineMs: 10_000,
			}),
		).rejects.toMatchObject({ code: "too_large" });
		await expect(
			files.putStream(randomUUID(), testBody([one], "error").stream, LONG),
		).rejects.toThrow("client went away");
		await expect(
			files.putStream(randomUUID(), testBody([one], "stall").stream, {
				maxBytes: 1000,
				deadlineMs: 30,
			}),
		).rejects.toMatchObject({ code: "timeout" });
		expect(s3.requests).toEqual([]);
		expect(filesUnder(temp)).toEqual([]);
	});

	it("removes the temporary file when S3 refuses the PUT, with a one-line error and no secret", async () => {
		const { s3, cfg } = await fake();
		const temp = tempDir();
		const files = s3Store(cfg, undefined, temp);
		s3.failWith(403, "PUT");
		const e = await files
			.putStream(randomUUID(), testBody([new Uint8Array(10)]).stream, LONG)
			.then(
				() => new Error("no error"),
				(x: Error) => x,
			);
		expect(e.message).toMatch(/403.*AccessDenied/);
		expect(e.message).not.toContain(SECRET);
		expect(filesUnder(temp)).toEqual([]);
	});
});

describe("createS3FileStore putStream when S3 cannot be reached", () => {
	it("rejects with the network code and closes the temporary file it opened (no fd kept on an unlinked file)", async () => {
		const temp = tempDir();
		const files = s3Store(
			{
				...base,
				endpoint: `http://127.0.0.1:${await closedPort()}`,
				prefix: "ocicat/",
				pathStyle: true,
			},
			undefined,
			temp,
		);
		// Let descriptors from earlier tests settle before counting.
		await new Promise((r) => setTimeout(r, 50));
		const before = readdirSync("/dev/fd").length;
		for (let i = 0; i < 10; i++)
			await expect(
				files.putStream(
					randomUUID(),
					// Larger than the file reader's first read, so it stays open.
					testBody(chunks(new Uint8Array(1024 * 1024).fill(1), 64 * 1024))
						.stream,
					{ maxBytes: 2_000_000, deadlineMs: 10_000 },
				),
			).rejects.toThrow(/ECONNREFUSED/);
		expect(filesUnder(temp)).toEqual([]);
		await vi.waitFor(() =>
			expect(readdirSync("/dev/fd").length).toBeLessThanOrEqual(before + 1),
		);
	});
});

describe("prepareTempDir", () => {
	it("creates the directory and removes only .tmp files older than 24 h", async () => {
		const dir = join(tempDir(), "data", "tmp");
		await prepareTempDir(dir);
		expect(filesUnder(dir)).toEqual([]);
		mkdirSync(dir, { recursive: true });
		const old = new Date(Date.now() - 25 * 3600 * 1000);
		for (const name of ["old.tmp", "fresh.tmp", "old.keep"]) {
			writeFileSync(join(dir, name), "x");
			if (name.startsWith("old")) utimesSync(join(dir, name), old, old);
		}
		await prepareTempDir(dir);
		expect(filesUnder(dir)).toEqual(["fresh.tmp", "old.keep"]);
	});
});

describe("checkS3Storage", () => {
	it("writes, reads and deletes an ocicat-check key that list ignores", async () => {
		const { s3, cfg } = await fake();
		const files = s3Store(cfg);
		await checkS3Storage(files, cfg);
		const calls = s3.requests.map((r) => r.method);
		expect(calls).toEqual(["GET", "PUT", "GET", "DELETE"]);
		expect(s3.requests[1]?.url).toMatch(
			/^\/ocicat-files\/ocicat\/ocicat-check-[0-9a-f-]{36}$/,
		);
		expect(s3.objects.size).toBe(0);
		s3.objects.set(`ocicat/ocicat-check-${randomUUID()}`, {
			data: Buffer.from("x"),
			modified: new Date(),
		});
		expect(await collect(files.list(""))).toEqual([]);
	});

	it("turns a 403 into a one-line BootError with the code and no secret", async () => {
		const { s3, cfg } = await fake();
		s3.failWith(403);
		const e = await checkS3Storage(s3Store(cfg), cfg).then(
			() => new Error("no error"),
			(x: Error) => x,
		);
		expect(e.name).toBe("BootError");
		expect(e.message).toMatch(
			/^Cannot use the S3 storage \(.*ocicat-files.*\): 403 AccessDenied/,
		);
		expect(e.message).not.toContain("\n");
		expect(e.message).not.toContain(SECRET);
	});

	it.each([
		["list", /403 AccessDenied \(list\)/],
		["DELETE", /403 AccessDenied \(delete\)/],
	])(
		"fails at boot when only %s is denied, naming the operation",
		async (only, re) => {
			const { s3, cfg } = await fake();
			s3.failWith(403, only);
			const e = await checkS3Storage(s3Store(cfg), cfg).then(
				() => new Error("no error"),
				(x: Error) => x,
			);
			expect(e.name).toBe("BootError");
			expect(e.message).toMatch(re);
			expect(e.message).not.toContain(SECRET);
			expect(e.message).not.toContain("\n");
		},
	);

	it("lists one page (max-keys=1) under the prefix", async () => {
		const { s3, cfg } = await fake();
		await checkS3Storage(s3Store(cfg), cfg);
		const l = s3.requests.find((r) => r.url.includes("list-type=2"));
		expect(l?.url).toContain("max-keys=1");
		expect(l?.url).toContain("prefix=ocicat%2F");
	});

	it("reports an unreachable endpoint and a missing bucket", async () => {
		const { cfg } = await fake();
		const down = { ...cfg, endpoint: `http://127.0.0.1:${await closedPort()}` };
		await expect(checkS3Storage(s3Store(down), down)).rejects.toThrow(
			/ECONNREFUSED/,
		);
		const wrong = { ...cfg, bucket: "nope" };
		await expect(checkS3Storage(s3Store(wrong), wrong)).rejects.toThrow(
			/404 NoSuchBucket/,
		);
	});
});
