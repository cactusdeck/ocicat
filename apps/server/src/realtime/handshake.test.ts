import { describe, expect, it } from "vitest";
import { bootRealtime, TestSocket } from "../testing/realtime";

async function refused(
	url: string,
	opts: { cookie?: string; origin?: string | null },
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
			name: "Otro equipo",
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
