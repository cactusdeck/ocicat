import { BOARD_BACKGROUND_MAX_BYTES } from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import type { TestClient } from "../../testing/client";
import { bootWork } from "../../testing/work";

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (size = 64) => {
	const data = new Uint8Array(size);
	data.set(PNG_HEAD);
	return data;
};

type Booted = Awaited<ReturnType<typeof bootWork>>;
type Sent = { status: number; headers: Headers; bytes: Uint8Array };
type Detail = {
	background:
		| { kind: "color"; color: string }
		| { kind: "image"; url: string }
		| null;
};

/** Raw request with the client's cookies (or a Bearer token). */
async function raw(
	b: Booted,
	who: TestClient | { token: string },
	method: string,
	path: string,
	body?: Uint8Array,
	headers: Record<string, string> = {},
): Promise<Sent> {
	const h: Record<string, string> = { ...headers };
	if ("token" in who) Object.assign(h, bearer(who.token));
	else {
		h.origin = "https://ocicat.test";
		const cookie = [...who.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		if (cookie) h.cookie = cookie;
	}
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
const text = (s: Sent) => new TextDecoder().decode(s.bytes);
const json = <T>(s: Sent) => JSON.parse(text(s)) as T;

const upload = (
	b: Booted,
	who: TestClient | { token: string },
	projectId: string,
	data: Uint8Array,
	type = "image/png",
) =>
	raw(b, who, "POST", `/projects/${projectId}/background`, data, {
		"content-type": type,
	});

describe("board background routes", () => {
	it("uploads a PNG (201) and serves it privately with ETag and 304", async () => {
		const b = await bootWork();
		const up = await upload(b, b.ana, b.open.id, png(100));
		expect(up.status).toBe(201);
		const detail = json<Detail>(up);
		if (detail.background?.kind !== "image") throw new Error("not an image");
		expect(detail.background.url).toMatch(
			new RegExp(`^/api/v1/projects/${b.open.id}/background\\?v=`),
		);
		const path = detail.background.url.replace("/api/v1", "");
		const got = await raw(b, b.ana, "GET", path);
		expect(got.status).toBe(200);
		expect(got.bytes).toHaveLength(100);
		expect(got.headers.get("content-type")).toBe("image/png");
		expect(got.headers.get("content-length")).toBe("100");
		expect(got.headers.get("cache-control")).toBe("private, max-age=86400");
		expect(got.headers.get("x-content-type-options")).toBe("nosniff");
		const etag = got.headers.get("etag");
		expect(etag).toMatch(/^"[0-9a-f-]{36}"$/);
		const again = await raw(b, b.ana, "GET", path, undefined, {
			"if-none-match": etag ?? "",
		});
		expect(again.status).toBe(304);
		expect(again.headers.get("cache-control")).toBe("private, max-age=86400");
		expect(again.bytes).toHaveLength(0);
	});

	it("is not reachable through the public /brand route", async () => {
		const b = await bootWork();
		const up = await upload(b, b.ana, b.open.id, png());
		const url = json<Detail>(up).background;
		if (url?.kind !== "image") throw new Error("not an image");
		const id = new URL(url.url, "https://x").searchParams.get("v") ?? "";
		const anon = await b.t.app.request(`/brand/${id}`);
		expect(anon.status).toBe(404);
		const noSession = await b.t.app.request(
			`/api/v1/projects/${b.open.id}/background`,
			{},
			{ incoming: { socket: { remoteAddress: "203.0.113.1" } } },
		);
		expect(noSession.status).toBe(401);
	});

	it("answers 413 too_large for 2 MB + 1, 422 for a fake PNG, and keeps nothing", async () => {
		const b = await bootWork();
		const big = await upload(
			b,
			b.ana,
			b.open.id,
			png(BOARD_BACKGROUND_MAX_BYTES + 1),
		);
		expect(big.status).toBe(413);
		expect(json<{ error: { code: string } }>(big).error.code).toBe("too_large");
		for (const data of [
			new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
			new TextEncoder().encode("<html><script>1</script></html>"),
		]) {
			const res = await upload(b, b.ana, b.open.id, data, "image/png");
			expect(res.status).toBe(422);
			expect(json<{ error: { code: string } }>(res).error.code).toBe(
				"validation",
			);
		}
		const got = await raw(b, b.ana, "GET", `/projects/${b.open.id}/background`);
		expect(got.status).toBe(404);
	});

	it("DELETE removes the image (200 with the detail) and GET is then 404", async () => {
		const b = await bootWork();
		await upload(b, b.ana, b.open.id, png());
		const del = await raw(
			b,
			b.ana,
			"DELETE",
			`/projects/${b.open.id}/background`,
		);
		expect(del.status).toBe(200);
		expect(json<Detail>(del).background).toBeNull();
		const got = await raw(b, b.ana, "GET", `/projects/${b.open.id}/background`);
		expect(got.status).toBe(404);
	});

	it("PATCH sets a palette colour and rejects an invented one", async () => {
		const b = await bootWork();
		const ok = await b.ana.patch(`/projects/${b.open.id}`, {
			background: { kind: "color", color: "blue" },
		});
		expect(ok.status).toBe(200);
		const detail = await b.ana.get<Detail>(
			`/workspaces/${b.ws.id}/projects/${b.open.id}`,
		);
		expect(detail.body.background).toEqual({ kind: "color", color: "blue" });
		const bad = await b.ana.patch(`/projects/${b.open.id}`, {
			background: { kind: "color", color: "chartreuse" },
		});
		expect(bad.status).toBe(422);
		const cleared = await b.ana.patch(`/projects/${b.open.id}`, {
			background: null,
		});
		expect(cleared.status).toBe(200);
	});

	it("a stranger and a member without access get the same 404 as for a missing project", async () => {
		const b = await bootWork();
		await upload(b, b.ana, b.secret.id, png());
		const missing = await raw(
			b,
			b.ana,
			"GET",
			"/projects/no-such-project/background",
		);
		expect(missing.status).toBe(404);
		for (const who of [b.bea.client, b.gus.client]) {
			const get = await raw(
				b,
				who,
				"GET",
				`/projects/${b.secret.id}/background`,
			);
			expect(get.status).toBe(404);
			expect(text(get)).toBe(text(missing));
			const post = await upload(b, who, b.secret.id, png());
			expect(post.status).toBe(404);
			const del = await raw(
				b,
				who,
				"DELETE",
				`/projects/${b.secret.id}/background`,
			);
			expect(del.status).toBe(404);
		}
		const noSuchPost = await upload(b, b.ana, "no-such-project", png());
		expect(noSuchPost.status).toBe(404);
	});

	it("a member can change it and read it, like any project setting", async () => {
		const b = await bootWork();
		const post = await upload(b, b.bea.client, b.open.id, png());
		expect(post.status).toBe(201);
		const get = await raw(
			b,
			b.bea.client,
			"GET",
			`/projects/${b.open.id}/background`,
		);
		expect(get.status).toBe(200);
	});

	it("a read token reads the background; no token can change it", async () => {
		const b = await bootWork();
		await upload(b, b.ana, b.open.id, png());
		const read = await mintToken(b.ana, b.ws.id, { scope: "read" });
		const write = await mintToken(b.ana, b.ws.id, { scope: "write" });
		const got = await raw(
			b,
			{ token: read.token },
			"GET",
			`/projects/${b.open.id}/background`,
		);
		expect(got.status).toBe(200);
		for (const t of [read.token, write.token]) {
			const post = await upload(b, { token: t }, b.open.id, png());
			expect([403, 404]).toContain(post.status);
			const del = await raw(
				b,
				{ token: t },
				"DELETE",
				`/projects/${b.open.id}/background`,
			);
			expect([403, 404]).toContain(del.status);
		}
	});

	it("a token limited to another project gets 404", async () => {
		const b = await bootWork();
		await upload(b, b.ana, b.open.id, png());
		const tok = await mintToken(b.ana, b.ws.id, {
			scope: "read",
			projectIds: [b.secret.id],
		});
		const got = await raw(
			b,
			{ token: tok.token },
			"GET",
			`/projects/${b.open.id}/background`,
		);
		expect(got.status).toBe(404);
	});
});

describe("content width in /auth/me", () => {
	it("is contained by default, PATCH changes it and /auth/me shows it", async () => {
		const b = await bootWork();
		const me = await b.ana.get<{ user: { contentWidth: string } }>("/auth/me");
		expect(me.body.user.contentWidth).toBe("contained");
		const patched = await b.ana.patch<{ contentWidth: string }>("/auth/me", {
			contentWidth: "full",
		});
		expect(patched.status).toBe(200);
		expect(patched.body.contentWidth).toBe("full");
		const again = await b.ana.get<{ user: { contentWidth: string } }>(
			"/auth/me",
		);
		expect(again.body.user.contentWidth).toBe("full");
		const bad = await b.ana.patch("/auth/me", { contentWidth: "huge" });
		expect(bad.status).toBe(422);
	});
});

describe("density in /auth/me", () => {
	it("is comfortable by default, PATCH changes it and /auth/me shows it", async () => {
		const b = await bootWork();
		const me = await b.ana.get<{ user: { density: string } }>("/auth/me");
		expect(me.body.user.density).toBe("comfortable");
		const patched = await b.ana.patch<{ density: string }>("/auth/me", {
			density: "compact",
		});
		expect(patched.status).toBe(200);
		expect(patched.body.density).toBe("compact");
		const again = await b.ana.get<{ user: { density: string } }>("/auth/me");
		expect(again.body.user.density).toBe("compact");
	});

	it("rejects an unknown density with 422, and a token cannot reach it", async () => {
		const b = await bootWork();
		const bad = await b.ana.patch("/auth/me", { density: "tiny" });
		expect(bad.status).toBe(422);
		const tok = await mintToken(b.ana, b.ws.id);
		const res = await raw(
			b,
			{ token: tok.token },
			"PATCH",
			"/auth/me",
			new TextEncoder().encode('{"density":"compact"}'),
			{ "content-type": "application/json" },
		);
		expect([401, 403, 404]).toContain(res.status);
	});
});
