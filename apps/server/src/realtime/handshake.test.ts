import { connect } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { mintToken } from "../testing/bearer";
import { bootRealtime, TestSocket } from "../testing/realtime";

async function refused(
	url: string,
	opts: Parameters<typeof TestSocket.open>[1],
): Promise<number> {
	try {
		await TestSocket.open(url, opts);
	} catch (err) {
		return (err as { status: number }).status;
	}
	throw new Error("the upgrade was accepted");
}

describe("GET /api/v1/realtime: handshake, auth and origin", () => {
	it("refuses with 401 when there is no session cookie", async () => {
		const r = await bootRealtime();
		expect(await refused(r.wsUrl, { origin: r.origin })).toBe(401);
		expect(await refused(r.wsUrl, {})).toBe(401);
	});

	it("refuses with 401 for a cookie that is not a session", async () => {
		const r = await bootRealtime();
		expect(
			await refused(r.wsUrl, { cookie: "no-such-token", origin: r.origin }),
		).toBe(401);
	});

	it("refuses with 403 an Origin from another site even with a valid cookie (cross-site hijack)", async () => {
		const r = await bootRealtime();
		const cookie = r.cookieOf(r.ana);
		expect(
			await refused(r.wsUrl, { cookie, origin: "https://evil.example" }),
		).toBe(403);
		expect(
			await refused(r.wsUrl, { cookie, origin: `${r.origin}.evil.example` }),
		).toBe(403);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("refuses with 403 a cookie without any Origin", async () => {
		const r = await bootRealtime();
		expect(
			await refused(r.wsUrl, { cookie: r.cookieOf(r.ana), origin: null }),
		).toBe(403);
	});

	it("refuses an expired session with 401", async () => {
		const r = await bootRealtime();
		const cookie = r.cookieOf(r.ana);
		r.t.ctx.advance(31 * 24 * 60 * 60 * 1000);
		expect(await refused(r.wsUrl, { cookie, origin: r.origin })).toBe(401);
	});

	it("opens with a valid cookie and the public Origin, and says hello", async () => {
		const r = await bootRealtime();
		const s = await TestSocket.open(r.wsUrl, {
			cookie: r.cookieOf(r.bea.client),
			origin: r.origin,
		});
		const hello = await s.hello();
		expect(hello).toMatchObject({ kind: "hello", protocol: 1 });
		if (hello.kind !== "hello") throw new Error("unreachable");
		expect(hello.connId).toMatch(/\S/);
		expect(Math.abs(hello.serverTime - r.t.ctx.now())).toBeLessThan(5_000);
		expect(r.rt.hub.size()).toBe(1);
	});

	it("answers any other upgrade path with 404 and never opens a socket", async () => {
		const r = await bootRealtime();
		const status = await refused(r.wsUrl.replace("/realtime", "/other"), {
			cookie: r.cookieOf(r.ana),
			origin: r.origin,
		});
		expect(status).toBe(404);
		expect(r.rt.hub.size()).toBe(0);
	});

	it.each([
		["another path", "/nowhere"],
		["the endpoint without a session", "/api/v1/realtime"],
	])(
		"a refused upgrade (%s) lets go of the connection, even when the peer keeps its side open",
		async (_what, path) => {
			const r = await bootRealtime();
			const socket = connect({
				port: r.port,
				host: "127.0.0.1",
				allowHalfOpen: true,
			});
			socket.on("error", () => {});
			let text = "";
			socket.on("data", (c: Buffer) => {
				text += c.toString();
			});
			await new Promise((resolve) => socket.once("connect", resolve));
			socket.write(
				`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
			);
			// The peer never closes its side: the server must not keep the connection.
			await vi.waitFor(() => expect(text).toContain("HTTP/1.1"));
			await vi.waitFor(async () => expect(await r.connections()).toBe(0), {
				timeout: 1_000,
			});
			socket.destroy();
			expect(text).toMatch(/^HTTP\/1\.1 40[14] /);
		},
	);

	it("answers a plain GET to the endpoint with 426 Upgrade Required", async () => {
		const r = await bootRealtime();
		const res = await fetch(`${r.url}/api/v1/realtime`);
		expect(res.status).toBe(426);
	});

	it("watching a workspace the person cannot read says bye access and closes", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.gus.client, { watch: false });
		s.send({ kind: "watch", workspaceId: "no-such-workspace" });
		await s.next((m) => m.kind === "bye");
		expect(s.byes()).toEqual(["access"]);
		expect((await s.closed()).code).toBe(1000);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("watching a real workspace the person does not belong to says bye access", async () => {
		const { createWorkspace } = await import("@cactusdeck/pulso-core");
		const r = await bootRealtime();
		const other = await createWorkspace(r.t.ctx, r.admin, {
			name: "Another team",
		});
		const s = await r.connect(r.bea.client, { watch: false });
		s.send({ kind: "watch", workspaceId: other.id });
		await s.next((m) => m.kind === "bye");
		expect(s.byes()).toEqual(["access"]);
	});

	it("sends no event before the connection has watched a workspace", async () => {
		const { openTask, flipTask } = await import("../testing/realtime");
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client, { watch: false });
		const task = await openTask(r);
		await flipTask(r, r.open.id, task.id);
		await r.flush(s);
		expect(s.events()).toEqual([]);
	});
});

describe("GET /api/v1/realtime: the session cookie's name", () => {
	it("on https only __Host-ocicat_session opens; plain ones planted ahead hide nothing and are no credential", async () => {
		const r = await bootRealtime();
		expect(r.cookieName).toBe("__Host-ocicat_session");
		const ana = r.cookieOf(r.ana);
		expect(ana).not.toBe("");
		expect(
			await refused(r.wsUrl, {
				cookieHeader: `ocicat_session=${ana}`,
				origin: r.origin,
			}),
		).toBe(401);
		const junk = Array.from({ length: 6 }, (_, i) => `ocicat_session=j${i}`);
		const s = await TestSocket.open(r.wsUrl, {
			cookieHeader: [
				...junk,
				`ocicat_session=${r.cookieOf(r.bea.client)}`,
				`__Host-ocicat_session=${ana}`,
			].join("; "),
			origin: r.origin,
		});
		expect((await s.hello()).kind).toBe("hello");
		const tok = await mintToken(r.ana, r.ws.id);
		const withToken = await TestSocket.open(r.wsUrl, {
			bearer: tok.token,
			cookieHeader: "ocicat_session=planted",
			origin: null,
		});
		expect((await withToken.hello()).kind).toBe("hello");
		expect(
			await refused(r.wsUrl, {
				bearer: tok.token,
				cookieHeader: "__Host-ocicat_session=x",
				origin: null,
			}),
		).toBe(400);
	});

	it("on http (localhost) the plain name opens, as before, and with a Bearer is 400", async () => {
		const r = await bootRealtime({
			config: { publicUrl: "http://localhost:3000" },
		});
		expect(r.cookieName).toBe("ocicat_session");
		const s = await r.connect(r.ana, { watch: false });
		expect(s.messages[0]?.kind).toBe("hello");
		expect(
			await refused(r.wsUrl, {
				cookie: r.cookieOf(r.ana),
				cookieName: "__Host-ocicat_session",
				origin: r.origin,
			}),
		).toBe(401);
		const tok = await mintToken(r.ana, r.ws.id);
		expect(
			await refused(r.wsUrl, {
				bearer: tok.token,
				cookieHeader: "ocicat_session=x",
				origin: null,
			}),
		).toBe(400);
	});
});
