import { createProject, createTask } from "@cactusdeck/pulso-core";
import { ATTACHMENT_MAX_BYTES } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { makeTestApp, SETUP_BODY, type TestClient } from "../../testing/client";

type Booted = Awaited<ReturnType<typeof boot>>;

async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string; slug: string };
	}>("/setup", SETUP_BODY);
	const ws = setup.body.workspace;
	const admin = {
		kind: "user",
		userId: setup.body.user.id,
		via: "web",
	} as const;
	const bea = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "bea@example.com",
	});
	const open = await createProject(t.ctx, admin, ws.id, {
		name: "Abierto",
		key: "OPN",
	});
	const secret = await createProject(t.ctx, admin, ws.id, {
		name: "Secreto",
		key: "SEC",
		visibility: "restricted",
	});
	const task = await createTask(t.ctx, admin, {
		projectId: open.id,
		title: "Abierta",
	});
	const secretTask = await createTask(t.ctx, admin, {
		projectId: secret.id,
		title: "Secreta",
	});
	return { t, ana, bea, task, secretTask };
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
	origin: string | null = "https://pulso.test",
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
) {
	const res = await raw(
		b,
		client,
		"POST",
		`/tasks/${taskId}/attachments?name=${encodeURIComponent(name)}`,
		body,
		{ "content-type": type },
	);
	return { res, dto: (res.status === 201 ? json(res) : null) as Uploaded };
}

const apiPath = (url: string) => url.replace("/api/v1", "");

describe("attachment routes", () => {
	it("uploads (201) and serves a PNG inline with the same bytes", async () => {
		const b = await boot();
		const png = new Uint8Array([0x89, 0x50, 0x4e]);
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
			size: 3,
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
	});

	it.each([
		["text/html", "p.html"],
		["image/svg+xml", "p.svg"],
		["application/xhtml+xml", "p.xhtml"],
		["application/pdf", "p.pdf"],
		["no es un tipo", "p.bin"],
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
			"informe final ñ.pdf",
			"application/pdf",
			new Uint8Array([1]),
		);
		const got = await raw(b, b.ana, "GET", apiPath(dto.url));
		expect(got.headers.get("content-disposition")).toBe(
			"attachment; filename*=UTF-8''informe%20final%20%C3%B1.pdf",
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
			"attachment; filename*=UTF-8''a%27b%28c%29%2A%22%3BX-Evil%3A%201.txt",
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
		);
		expect(res.status).toBe(413);
		expect(json(res)).toEqual({
			error: { code: "validation", message: "La petición es demasiado grande" },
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
