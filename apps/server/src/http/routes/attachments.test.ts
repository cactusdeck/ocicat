import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FileStore } from "@ocicat/core";
import { createTask, setProjectAccess, setProjectArchived } from "@ocicat/core";
import {
	ATTACHMENT_MAX_BYTES,
	ATTACHMENT_READ_DEADLINE_MS,
	ATTACHMENTS_MAX_PER_TASK,
} from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { chunks, testBody } from "../../adapters/fileStoreContract";
import { createDiskFileStore } from "../../adapters/files";
import { filesUnder, tempDir } from "../../testing";
import type { TestClient } from "../../testing/client";
import { bootWork } from "../../testing/work";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);

type ErrBody = {
	size: number;
	error: { code: string; details: { limit: number } };
};

type Booted = Awaited<ReturnType<typeof boot>>;

async function boot() {
	const w = await bootWork();
	const task = await createTask(w.t.ctx, w.admin, {
		projectId: w.open.id,
		title: "Open task",
	});
	return { ...w, task };
}

type Sent = { status: number; headers: Headers; bytes: Uint8Array };

/** Raw request with the client's cookies (the test client only speaks text). */
async function raw(
	b: Booted,
	client: TestClient,
	method: string,
	path: string,
	body?: Uint8Array,
	headers: Record<string, string> = {},
	origin: string | null = "https://ocicat.test",
): Promise<Sent> {
	const h: Record<string, string> = { ...headers };
	if (origin) h.origin = origin;
	const cookie = [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	if (cookie) h.cookie = cookie;
	const res = await b.t.app.request(
		`/api/v1${path}`,
		{ method, headers: h, body: body ?? null },
		{ incoming: { socket: { remoteAddress: "203.0.113.1" } } },
	);
	return {
		status: res.status,
		headers: res.headers,
		bytes: new Uint8Array(await res.arrayBuffer()),
	};
}

const json = (s: Sent) => JSON.parse(new TextDecoder().decode(s.bytes));

type Uploaded = {
	id: string;
	name: string;
	size: number;
	contentType: string;
	url: string;
};

async function upload(
	b: Booted,
	client: TestClient,
	taskId: string,
	name: string,
	type: string,
	body: Uint8Array,
	headers: Record<string, string> = {},
) {
	const res = await raw(
		b,
		client,
		"POST",
		`/tasks/${taskId}/attachments?name=${encodeURIComponent(name)}`,
		body,
		{ "content-type": type, ...headers },
	);
	return { res, dto: (res.status === 201 ? json(res) : null) as Uploaded };
}

const apiPath = (url: string) => url.replace("/api/v1", "");

describe("attachment routes", () => {
	it("uploads (201) and serves a PNG inline with the same bytes", async () => {
		const b = await boot();
		const png = PNG;
		const { res, dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"a.png",
			"image/png",
			png,
		);
		expect(res.status).toBe(201);
		expect(dto).toMatchObject({
			name: "a.png",
			size: PNG.length,
			contentType: "image/png",
		});
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		expect(got.status).toBe(200);
		expect(Array.from(got.bytes)).toEqual(Array.from(png));
		expect(got.headers.get("content-type")).toBe("image/png");
		expect(got.headers.get("content-disposition")).toMatch(/^inline/);
		expect(got.headers.get("content-security-policy")).toBe(
			"sandbox; default-src 'none'",
		);
		expect(got.headers.get("x-content-type-options")).toBe("nosniff");
		expect(got.headers.get("cross-origin-resource-policy")).toBe("same-origin");
	});

	it("sends a 3 MB download byte for byte with its Content-Length", async () => {
		const b = await boot();
		b.t.ctx.files = createDiskFileStore(join(tempDir(), "files"));
		const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7) % 256);
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"big.bin",
			"application/zip",
			big,
		);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		expect(got.status).toBe(200);
		expect(got.headers.get("content-length")).toBe(String(big.length));
		expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
		expect(got.headers.get("content-security-policy")).toContain("sandbox");
		expect(got.headers.get("cross-origin-resource-policy")).toBe("same-origin");
		expect(got.bytes).toEqual(big);
	});

	it("never compresses a download, even text asked for with gzip: it streams with the file's Content-Length", async () => {
		const b = await boot();
		b.t.ctx.files = createDiskFileStore(join(tempDir(), "files"));
		const text = new TextEncoder().encode("log line\n".repeat(4096));
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"log.txt",
			"text/plain",
			text,
		);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url), undefined, {
			"accept-encoding": "gzip",
		});
		expect(got.status).toBe(200);
		// Two locks: a download is never a compressible type, and /api/ is never compressed.
		expect(got.headers.get("content-type")).toBe("application/octet-stream");
		expect(got.headers.get("content-encoding")).toBeNull();
		expect(got.headers.get("content-length")).toBe(String(text.length));
		expect(got.bytes).toEqual(text);
	});

	it("answers 507 with the standard error body and stores nothing when the disk is nearly full", async () => {
		const b = await boot();
		const dir = join(tempDir(), "files");
		b.t.ctx.files = createDiskFileStore(dir, { freeBytes: async () => 1024 });
		const { res } = await upload(
			b,
			b.ana,
			b.task.id,
			"a.png",
			"image/png",
			PNG,
			{ "accept-language": "es" },
		);
		expect(res.status).toBe(507);
		expect(json(res)).toMatchObject({
			error: {
				code: "storage_full",
				message: expect.stringContaining("espacio"),
			},
		});
		expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
		const list = await b.ana.get<{ attachments?: unknown[] }>(
			`/tasks/${b.task.id}`,
		);
		expect(JSON.stringify(list.body)).not.toContain("a.png");
	});

	it.each([
		["text/html", "p.html"],
		["image/svg+xml", "p.svg"],
		["application/xhtml+xml", "p.xhtml"],
		["application/pdf", "p.pdf"],
		["not a type", "p.bin"],
	])("never serves %s inline", async (type, name) => {
		const b = await boot();
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			name,
			type,
			new TextEncoder().encode("<script>alert(1)</script>"),
		);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		expect(got.headers.get("content-type")).toBe("application/octet-stream");
		expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
		expect(got.headers.get("content-security-policy")).toContain("sandbox");
	});

	it("encodes the file name in filename*", async () => {
		const b = await boot();
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"final report ñ.pdf",
			"application/pdf",
			new Uint8Array([1]),
		);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		expect(got.headers.get("content-disposition")).toBe(
			"attachment; filename=\"final report _.pdf\"; filename*=UTF-8''final%20report%20%C3%B1.pdf",
		);
	});

	it("keeps quotes and header-breaking characters out of the disposition", async () => {
		const b = await boot();
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"a'b(c)*\";\r\nX-Evil: 1.txt",
			"text/plain",
			new Uint8Array([1]),
		);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		expect(got.headers.get("content-disposition")).toBe(
			"attachment; filename=\"a'b(c)*_;X-Evil: 1.txt\"; filename*=UTF-8''a%27b%28c%29%2A%22%3BX-Evil%3A%201.txt",
		);
		expect(got.headers.get("x-evil")).toBeNull();
	});

	it("answers 413 with the standard body for 25 MB + 1 and stores nothing", async () => {
		const b = await boot();
		const { res } = await upload(
			b,
			b.ana,
			b.task.id,
			"big.bin",
			"application/octet-stream",
			new Uint8Array(ATTACHMENT_MAX_BYTES + 1),
			{ "accept-language": "es" },
		);
		expect(res.status).toBe(413);
		expect(json(res)).toEqual({
			error: {
				code: "too_large",
				message: "El archivo supera el máximo de 25 MB",
				details: { field: "file", max: ATTACHMENT_MAX_BYTES },
			},
		});
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});

	it("accepts exactly 25 MB", async () => {
		const b = await boot();
		const { res } = await upload(
			b,
			b.ana,
			b.task.id,
			"max.bin",
			"application/octet-stream",
			new Uint8Array(ATTACHMENT_MAX_BYTES),
		);
		expect(res.status).toBe(201);
	});

	it("answers 413 from a declared Content-Length without storing", async () => {
		const b = await boot();
		const res = await raw(
			b,
			b.ana,
			"POST",
			`/tasks/${b.task.id}/attachments?name=x`,
			new Uint8Array([1]),
			{ "content-length": String(ATTACHMENT_MAX_BYTES + 1) },
		);
		expect(res.status).toBe(413);
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});

	it("answers 422 for an empty body", async () => {
		const b = await boot();
		const { res } = await upload(
			b,
			b.ana,
			b.task.id,
			"a.txt",
			"text/plain",
			new Uint8Array(0),
		);
		expect(res.status).toBe(422);
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});

	it("answers 404 to someone without access, on every door", async () => {
		const b = await boot();
		const { dto } = await upload(
			b,
			b.ana,
			b.secretTask.id,
			"s.txt",
			"text/plain",
			new Uint8Array([1]),
		);
		const get = await raw(b, b.bea.client, "GET", apiPath(dto.url));
		expect(get.status).toBe(404);
		expect(json(get).error.code).toBe("not_found");
		expect(
			(await raw(b, b.bea.client, "DELETE", `/attachments/${dto.id}`)).status,
		).toBe(404);
		const post = await upload(
			b,
			b.bea.client,
			b.secretTask.id,
			"x.txt",
			"text/plain",
			new Uint8Array([1]),
		);
		expect(post.res.status).toBe(404);
		expect(b.t.ctx.storedFiles.size).toBe(1);
	});

	it("answers 401 without a session and 403 without Origin", async () => {
		const b = await boot();
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"a.txt",
			"text/plain",
			new Uint8Array([1]),
		);
		expect(
			(await raw(b, b.t.client(), "GET", `/attachments/${dto.id}/content`))
				.status,
		).toBe(401);
		const noOrigin = await raw(
			b,
			b.ana,
			"POST",
			`/tasks/${b.task.id}/attachments?name=a`,
			new Uint8Array([1]),
			{},
			null,
		);
		expect(noOrigin.status).toBe(403);
		const noOriginDelete = await raw(
			b,
			b.ana,
			"DELETE",
			`/attachments/${dto.id}`,
			undefined,
			{},
			null,
		);
		expect(noOriginDelete.status).toBe(403);
		expect(b.t.ctx.storedFiles.size).toBe(1);
	});

	it("deletes (204), and then the content is 404", async () => {
		const b = await boot();
		const { dto } = await upload(
			b,
			b.ana,
			b.task.id,
			"a.txt",
			"text/plain",
			new Uint8Array([1]),
		);
		expect(
			(await raw(b, b.ana, "DELETE", `/attachments/${dto.id}`)).status,
		).toBe(204);
		expect(b.t.ctx.storedFiles.size).toBe(0);
		expect(
			(await raw(b, b.ana, "GET", `/attachments/${dto.id}/content`)).status,
		).toBe(404);
	});

	it.each([
		"..%2F..%2Fetc%2Fpasswd",
		"%2Fetc%2Fpasswd",
		"..",
		"%2e%2e%2f",
		"a%5Cb",
		"a%00b",
	])(
		"rejects the id %s with 404 before the file store is touched",
		async (id) => {
			const b = await boot();
			let touched = 0;
			const files = b.t.ctx.files;
			for (const op of ["put", "get", "delete"] as const) {
				const real = files[op].bind(files) as (
					...a: unknown[]
				) => Promise<unknown>;
				(files as unknown as Record<string, unknown>)[op] = async (
					...a: unknown[]
				) => {
					touched++;
					return real(...a);
				};
			}
			for (const [method, path] of [
				["GET", `/attachments/${id}/content`],
				["DELETE", `/attachments/${id}`],
				["POST", `/tasks/${id}/attachments?name=x`],
			] as const) {
				const res = await raw(
					b,
					b.ana,
					method,
					path,
					method === "POST" ? new Uint8Array([1]) : undefined,
				);
				expect(res.status).toBe(404);
			}
			expect(touched).toBe(0);
		},
	);
});

describe("attachment upload resources", () => {
	const streamBody = (opts: { onPull?: () => void } = {}) => {
		let ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
		const stream = new ReadableStream<Uint8Array>(
			{
				start(c) {
					ctl = c;
				},
				pull() {
					opts.onPull?.();
				},
			},
			{ highWaterMark: 0 },
		);
		return {
			stream,
			finish: (n = 1) => {
				ctl?.enqueue(new Uint8Array(n).fill(7));
				ctl?.close();
			},
			fail: () => ctl?.error(new Error("client went away")),
		};
	};

	const post = (
		b: Booted,
		client: TestClient,
		taskId: string,
		body: ReadableStream | Uint8Array,
		headers: Record<string, string> = {},
	) => {
		const cookie = [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		return b.t.app.request(
			`/api/v1/tasks/${taskId}/attachments?name=a.bin`,
			{
				method: "POST",
				headers: { origin: "https://ocicat.test", cookie, ...headers },
				body,
				duplex: "half",
			} as RequestInit,
			{ incoming: { socket: { remoteAddress: "203.0.113.1" } } },
		);
	};

	const until = async (cond: () => boolean) => {
		for (let i = 0; i < 200 && !cond(); i++)
			await new Promise((r) => setTimeout(r, 5));
		expect(cond()).toBe(true);
	};

	/** Counts `putStream` calls and lets a test change the options the route passes. */
	const watchPutStream = (
		files: FileStore,
		opts: (o: { maxBytes: number; deadlineMs: number }) => {
			maxBytes: number;
			deadlineMs: number;
		} = (o) => o,
	) => {
		const seen: Array<{ maxBytes: number; deadlineMs: number }> = [];
		const real = files.putStream.bind(files);
		files.putStream = (key, body, o) => {
			seen.push(o);
			return real(key, body, opts(o));
		};
		return seen;
	};

	it("checks access before reading: an outsider's body is never read", async () => {
		const b = await boot();
		const seen = watchPutStream(b.t.ctx.files);
		let pulls = 0;
		const body = streamBody({ onPull: () => pulls++ });
		const res = await post(b, b.bea.client, b.secretTask.id, body.stream);
		expect(res.status).toBe(404);
		expect(seen).toEqual([]);
		expect(pulls).toBe(0);
	});

	it("answers 413 too_large from a large Content-Length without pulling a byte", async () => {
		const b = await boot();
		let pulls = 0;
		const body = streamBody({ onPull: () => pulls++ });
		const res = await post(b, b.ana, b.task.id, body.stream, {
			"content-length": String(ATTACHMENT_MAX_BYTES + 1),
		});
		expect(res.status).toBe(413);
		expect(((await res.json()) as ErrBody).error.code).toBe("too_large");
		expect(pulls).toBe(0);
	});

	it("answers 400 when the body is longer than its Content-Length, and stores nothing", async () => {
		const b = await boot();
		const res = await post(b, b.ana, b.task.id, new Uint8Array(10), {
			"content-length": "5",
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as ErrBody).error.code).toBe("validation");
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});

	it("answers 400 when the body ends before its Content-Length (the client stopped), and stores nothing", async () => {
		const b = await boot();
		const res = await post(b, b.ana, b.task.id, new Uint8Array(3).fill(1), {
			"content-length": "10",
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as ErrBody).error.code).toBe("validation");
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});

	it("lets a person read 2 uploads at once and a workspace 3, answers 429 past them, and frees the slots", async () => {
		const b = await boot();
		let pulls = 0;
		const bodies = Array.from({ length: 3 }, () =>
			streamBody({ onPull: () => pulls++ }),
		);
		const running = [
			post(b, b.ana, b.task.id, bodies[0]?.stream as ReadableStream),
			post(b, b.ana, b.task.id, bodies[1]?.stream as ReadableStream),
		];
		await until(() => pulls >= 2);
		const third = await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(third.status).toBe(429);
		expect(third.headers.get("retry-after")).toBe("2");
		expect(((await third.json()) as ErrBody).error.code).toBe("rate_limited");
		running.push(
			post(b, b.bea.client, b.task.id, bodies[2]?.stream as ReadableStream),
		);
		await until(() => pulls >= 3);
		// The workspace holds 3 of the 4: its next upload waits for one to end.
		const fourth = await post(b, b.bea.client, b.task.id, new Uint8Array([1]));
		expect(fourth.status).toBe(429);
		for (const x of bodies) x.finish();
		expect((await Promise.all(running)).map((r) => r.status)).toEqual([
			201, 201, 201,
		]);
		const later = await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(later.status).toBe(201);
	});

	it("gives the whole body ATTACHMENT_READ_DEADLINE_MS; a slow client gets 408 and frees its slot", async () => {
		const b = await boot();
		expect(ATTACHMENT_READ_DEADLINE_MS).toBe(60_000);
		// The route passes the shared limits...
		const seen = watchPutStream(b.t.ctx.files, (o) => ({
			...o,
			deadlineMs: seen.length > 1 ? 40 : o.deadlineMs,
		}));
		await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(seen).toEqual([
			{
				maxBytes: ATTACHMENT_MAX_BYTES,
				deadlineMs: ATTACHMENT_READ_DEADLINE_MS,
			},
		]);
		const stored = b.t.ctx.storedFiles.size;
		// ...and two stalled clients (a person's share of the slots), with a
		// short deadline for the test, are cut off.
		let pulls = 0;
		const bodies = Array.from({ length: 2 }, () =>
			streamBody({ onPull: () => pulls++ }),
		);
		const running = bodies.map((x) => post(b, b.ana, b.task.id, x.stream));
		await until(() => pulls >= 2);
		const answers = await Promise.all(running);
		expect(answers.map((r) => r.status)).toEqual([408, 408]);
		const [first] = answers;
		expect(((await first?.json()) as ErrBody | undefined)?.error.code).toBe(
			"timeout",
		);
		expect(b.t.ctx.storedFiles.size).toBe(stored);
		const ok = await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(ok.status).toBe(201);
	});

	it("frees the slot after a failed or aborted upload", async () => {
		const b = await boot();
		let pulls = 0;
		const bodies = Array.from({ length: 2 }, () =>
			streamBody({ onPull: () => pulls++ }),
		);
		const running = bodies.map((x) =>
			Promise.resolve(post(b, b.ana, b.task.id, x.stream)).catch(() => null),
		);
		await until(() => pulls >= 2);
		for (const x of bodies) x.fail();
		await Promise.all(running);
		for (let i = 0; i < 5; i++) {
			const big = await post(
				b,
				b.ana,
				b.task.id,
				new Uint8Array(ATTACHMENT_MAX_BYTES + 1),
			);
			expect(big.status).toBe(413);
		}
		const ok = await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(ok.status).toBe(201);
	});

	it("answers 429 from the 61st upload of the hour per person", async () => {
		const b = await boot();
		const other = await createTask(b.t.ctx, b.admin, {
			projectId: b.open.id,
			title: "Another",
		});
		const statuses: number[] = [];
		for (let i = 0; i < 61; i++) {
			const res = await post(
				b,
				b.ana,
				i % 2 ? b.task.id : other.id,
				new Uint8Array([1]),
			);
			statuses.push(res.status);
		}
		expect(statuses.slice(0, 60).every((s) => s === 201)).toBe(true);
		expect(statuses[60]).toBe(429);
		// Another person is not affected; time passing frees the window.
		const bea = await post(b, b.bea.client, b.task.id, new Uint8Array([1]));
		expect(bea.status).toBe(201);
		b.t.clock.now += 61 * 60 * 1000;
		expect((await post(b, b.ana, b.task.id, new Uint8Array([1]))).status).toBe(
			201,
		);
	});

	it("answers 422 with details.limit for the 51st attachment of a task", async () => {
		const b = await boot();
		const clearLimit = () => {
			b.t.clock.now += 61 * 60 * 1000;
		};
		for (let i = 0; i < ATTACHMENTS_MAX_PER_TASK; i++) {
			if (i === 40) clearLimit();
			expect(
				(await post(b, b.ana, b.task.id, new Uint8Array([1]))).status,
			).toBe(201);
		}
		const res = await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(res.status).toBe(422);
		expect(((await res.json()) as ErrBody).error.details.limit).toBe(
			ATTACHMENTS_MAX_PER_TASK,
		);
		expect(b.t.ctx.storedFiles.size).toBe(ATTACHMENTS_MAX_PER_TASK);
	});

	it("serves HTML or SVG claimed as image/png as a download", async () => {
		const b = await boot();
		for (const body of [
			"<script>alert(1)</script>",
			"<svg onload=alert(1)/>",
		]) {
			const { dto } = await upload(
				b,
				b.ana,
				b.task.id,
				"x.png",
				"image/png",
				new TextEncoder().encode(body),
			);
			expect(dto.contentType).toBe("application/octet-stream");
			const got = await raw(b, b.ana, "GET", apiPath(dto.url));
			expect(got.headers.get("content-type")).toBe("application/octet-stream");
			expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
		}
	});

	it("answers 409 for an upload to an archived project", async () => {
		const b = await boot();
		await setProjectArchived(b.t.ctx, b.admin, b.open.id, true);
		const res = await post(b, b.ana, b.task.id, new Uint8Array([1]));
		expect(res.status).toBe(409);
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});

	it("answers 403 to a guest with a grant, who may read but not write", async () => {
		const b = await boot();
		await setProjectAccess(b.t.ctx, b.admin, b.open.id, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [b.gus.user.id],
		});
		const res = await post(b, b.gus.client, b.task.id, new Uint8Array([1]));
		expect(res.status).toBe(403);
		expect(b.t.ctx.storedFiles.size).toBe(0);
	});
});

describe("streaming uploads to disk", () => {
	const MiB = 1024 * 1024;

	const post = (
		b: Booted,
		taskId: string,
		body: ReadableStream<Uint8Array> | Uint8Array,
		headers: Record<string, string> = {},
		name = "a.bin",
	) => {
		const cookie = [...b.ana.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		return b.t.app.request(
			`/api/v1/tasks/${taskId}/attachments?name=${name}`,
			{
				method: "POST",
				headers: { origin: "https://ocicat.test", cookie, ...headers },
				body,
				duplex: "half",
			} as RequestInit,
			{ incoming: { socket: { remoteAddress: "203.0.113.1" } } },
		);
	};

	const attachedTo = async (b: Booted, taskId: string) =>
		(await b.ana.get<{ attachments: unknown[] }>(`/tasks/${taskId}`)).body
			.attachments;

	const onDisk = async () => {
		const b = await boot();
		const dir = join(tempDir(), "files");
		b.t.ctx.files = createDiskFileStore(dir);
		return { b, dir };
	};

	it("takes 25 MB without Content-Length (201) and serves the same bytes", async () => {
		const { b, dir } = await onDisk();
		const data = new Uint8Array(ATTACHMENT_MAX_BYTES);
		for (let i = 0; i < data.length; i += 4096) data[i] = (i / 4096) % 251;
		const res = await post(b, b.task.id, testBody(chunks(data, MiB)).stream);
		expect(res.status).toBe(201);
		const dto = (await res.json()) as Uploaded;
		expect(dto.size).toBe(ATTACHMENT_MAX_BYTES);
		expect(filesUnder(dir)).toHaveLength(1);
		expect(filesUnder(dir)[0]).not.toMatch(/\.tmp$/);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		// Compared as buffers: a deep equality over 25 MB takes seconds.
		expect(Buffer.from(got.bytes).equals(Buffer.from(data))).toBe(true);
	});

	it("answers 413 too_large to 25 MB + 1 without Content-Length and leaves no file, not even a .tmp", async () => {
		const { b, dir } = await onDisk();
		const body = testBody(
			chunks(new Uint8Array(ATTACHMENT_MAX_BYTES + 1), MiB),
		);
		const res = await post(b, b.task.id, body.stream);
		expect(res.status).toBe(413);
		expect(((await res.json()) as ErrBody).error.code).toBe("too_large");
		expect(body.cancelled).toBe(true);
		expect(filesUnder(dir)).toEqual([]);
		expect(await attachedTo(b, b.task.id)).toEqual([]);
	});

	it("answers 400 when the client goes away half way, and leaves no file", async () => {
		const { b, dir } = await onDisk();
		const body = testBody(chunks(new Uint8Array(3 * MiB), MiB), "error");
		const res = await post(b, b.task.id, body.stream, {
			"content-length": String(10 * MiB),
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as ErrBody).error.code).toBe("validation");
		expect(filesUnder(dir)).toEqual([]);
	});

	it("answers 400 when the body stops short of its Content-Length, and leaves no file", async () => {
		const { b, dir } = await onDisk();
		const res = await post(
			b,
			b.task.id,
			testBody(chunks(new Uint8Array(3 * MiB), MiB)).stream,
			{ "content-length": String(4 * MiB) },
		);
		expect(res.status).toBe(400);
		expect(filesUnder(dir)).toEqual([]);
	});

	it("answers 400 when the body runs past its Content-Length, and leaves no file", async () => {
		const { b, dir } = await onDisk();
		const body = testBody(chunks(new Uint8Array(3 * MiB), MiB));
		const res = await post(b, b.task.id, body.stream, {
			"content-length": String(2 * MiB),
		});
		expect(res.status).toBe(400);
		expect(body.cancelled).toBe(true);
		expect(filesUnder(dir)).toEqual([]);
	});

	it("answers 507 when the free space runs out half way, and leaves no file", async () => {
		const b = await boot();
		const dir = join(tempDir(), "files");
		let asked = 0;
		b.t.ctx.files = createDiskFileStore(dir, {
			freeBytes: async () => (asked++ < 1 ? 600 * MiB : 100 * MiB),
		});
		const res = await post(
			b,
			b.task.id,
			testBody(chunks(new Uint8Array(20 * MiB), MiB)).stream,
		);
		expect(res.status).toBe(507);
		expect(((await res.json()) as ErrBody).error.code).toBe("storage_full");
		expect(asked).toBe(2);
		expect(filesUnder(dir)).toEqual([]);
		expect(await attachedTo(b, b.task.id)).toEqual([]);
	});

	it("decides the image type from the first bytes even when they arrive in pieces", async () => {
		const { b } = await onDisk();
		const png = new Uint8Array(4096);
		png.set(PNG);
		const real = await post(
			b,
			b.task.id,
			testBody(chunks(png, 1024, 3)).stream,
			{ "content-type": "image/png" },
			"a.png",
		);
		expect(((await real.json()) as Uploaded).contentType).toBe("image/png");
		const fake = await post(
			b,
			b.task.id,
			testBody(chunks(new TextEncoder().encode("<svg onload=alert(1)/>"), 2))
				.stream,
			{ "content-type": "image/png" },
			"b.png",
		);
		expect(((await fake.json()) as Uploaded).contentType).toBe(
			"application/octet-stream",
		);
	});
});
