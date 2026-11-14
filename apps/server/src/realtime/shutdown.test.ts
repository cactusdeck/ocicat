import { describe, expect, it } from "vitest";
import { bootRealtime, TestSocket } from "../testing/realtime";

describe("orderly shutdown", () => {
	it("stop() sends bye shutdown to every connection and closes with 1001, before the server closes", async () => {
		const r = await bootRealtime();
		const a = await r.connect(r.ana);
		const b = await r.connect(r.bea.client);
		const idle = await r.connect(r.gus.client, { watch: false });
		await r.rt.stop();
		for (const s of [a, b, idle]) {
			await s.next((m) => m.kind === "bye");
			expect(s.byes()).toEqual(["shutdown"]);
			expect((await s.closed()).code).toBe(1001);
		}
		expect(r.rt.hub.size()).toBe(0);
	});

	it("stop() resolves even when a client never answers the close handshake", async () => {
		const r = await bootRealtime({ hub: { closeGraceMs: 100 } });
		const stuck = await r.connect(r.bea.client);
		stuck.ws.pause();
		const t0 = Date.now();
		await r.rt.stop();
		expect(Date.now() - t0).toBeLessThan(2000);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("after stop() new upgrades are refused with 503", async () => {
		const r = await bootRealtime();
		await r.rt.stop();
		const status = await TestSocket.open(r.wsUrl, {
			cookie: r.cookieOf(r.ana),
			origin: r.origin,
		}).then(
			() => 0,
			(e: { status: number }) => e.status,
		);
		expect(status).toBe(503);
	});

	it("stop() can be called twice", async () => {
		const r = await bootRealtime();
		await r.rt.stop();
		await r.rt.stop();
	});
});
