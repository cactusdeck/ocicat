import { setTimeout as sleep } from "node:timers/promises";
import {
	DEAD_AFTER_MS,
	HEARTBEAT_MS,
	type LiveEvent,
	MAX_CONNECTIONS_PER_USER,
	MAX_OUTBOX_BYTES,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootRealtime, waitUntil } from "../testing/realtime";

describe("limits, heartbeat and backpressure", () => {
	it("the 11th connection of a person closes the oldest with bye limit", async () => {
		const r = await bootRealtime();
		const first = await r.connect(r.bea.client);
		const others = [];
		for (let i = 1; i < MAX_CONNECTIONS_PER_USER; i++)
			others.push(await r.connect(r.bea.client));
		expect(r.rt.hub.size()).toBe(10);
		const eleventh = await r.connect(r.bea.client);
		await first.next((m) => m.kind === "bye");
		expect(first.byes()).toEqual(["limit"]);
		expect((await first.closed()).code).toBe(1000);
		expect(r.rt.hub.size()).toBe(10);
		expect(eleventh.closeInfo).toBeNull();
		for (const s of others) expect(s.closeInfo).toBeNull();
	});

	it("the limit is per person: Ana keeps her own ten", async () => {
		const r = await bootRealtime();
		for (let i = 0; i < 10; i++) await r.connect(r.bea.client);
		const ana = await r.connect(r.ana);
		expect(ana.closeInfo).toBeNull();
		expect(r.rt.hub.size()).toBe(11);
	});

	it("a message over 4 KB closes with 1008", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client);
		s.send(JSON.stringify({ kind: "pong", pad: "x".repeat(5000) }));
		expect((await s.closed()).code).toBe(1008);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("a message of exactly 4 KB is still read", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client);
		s.send(`{"kind":"pong"}${" ".repeat(4096 - 15)}`);
		await sleep(100);
		expect(s.closeInfo).toBeNull();
	});

	it("a frame over the 64 KB library limit closes with 1009", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client);
		s.send("x".repeat(70_000));
		expect((await s.closed()).code).toBe(1009);
	});

	it("21 messages inside 10 s close with 1008; 20 are fine", async () => {
		const r = await bootRealtime();
		const ok = await r.connect(r.bea.client, { watch: false });
		for (let i = 0; i < 20; i++) ok.send({ kind: "pong" });
		await sleep(150);
		expect(ok.closeInfo).toBeNull();
		const s = await r.connect(r.ana, { watch: false });
		for (let i = 0; i < 21; i++) s.send({ kind: "pong" });
		expect((await s.closed()).code).toBe(1008);
	});

	it("the 10 s window slides: 20 + 20 spread over more than 10 s is fine", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client, { watch: false });
		for (let i = 0; i < 20; i++) s.send({ kind: "pong" });
		await sleep(100);
		r.t.ctx.advance(10_001);
		for (let i = 0; i < 20; i++) s.send({ kind: "pong" });
		await sleep(150);
		expect(s.closeInfo).toBeNull();
	});

	it("binary frames close with 1003; garbage text and unknown messages are ignored", async () => {
		const r = await bootRealtime();
		const text = await r.connect(r.bea.client);
		text.send("not json");
		text.send({ kind: "teleport" });
		text.send({ kind: "watch" });
		await sleep(150);
		expect(text.closeInfo).toBeNull();
		const bin = await r.connect(r.ana);
		bin.ws.send(Buffer.from([1, 2, 3]));
		expect((await bin.closed()).code).toBe(1003);
	});

	it("heartbeat: a ping goes out each beat and a pong keeps the connection", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client);
		r.t.ctx.advance(HEARTBEAT_MS);
		r.rt.hub.heartbeat();
		await s.next((m) => m.kind === "ping");
		await sleep(100);
		r.t.ctx.advance(HEARTBEAT_MS);
		r.rt.hub.heartbeat();
		await sleep(100);
		expect(s.closeInfo).toBeNull();
		expect(s.messages.filter((m) => m.kind === "ping")).toHaveLength(2);
	});

	it("no pong in 60 s closes the connection", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client, { autoPong: false });
		r.t.ctx.advance(HEARTBEAT_MS);
		r.rt.hub.heartbeat();
		await s.next((m) => m.kind === "ping");
		expect(s.closeInfo).toBeNull();
		r.t.ctx.advance(DEAD_AFTER_MS - HEARTBEAT_MS);
		r.rt.hub.heartbeat();
		expect((await s.closed()).code).toBe(4408);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("a client that never reads is cut with 1013 once its queue passes 256 KB, and the server does not keep growing", async () => {
		const r = await bootRealtime({ hub: { overflowGraceMs: 10_000 } });
		const slow = await r.connect(r.bea.client);
		const hello = slow.messages[0];
		if (hello?.kind !== "hello") throw new Error("no hello");
		slow.ws.pause();
		const pad = "x".repeat(90);
		const event: LiveEvent = {
			type: "task",
			op: "updated",
			workspaceId: r.ws.id,
			projectId: r.open.id,
			taskId: pad,
			ref: pad,
			actorId: null,
			at: 1,
		};
		const rssBefore = process.memoryUsage().rss;
		let peak = 0;
		for (let batch = 0; batch < 600 && r.rt.hub.size() > 0; batch++) {
			r.t.ctx.bus.publish(Array.from({ length: 100 }, () => ({ event })));
			await sleep(2);
			peak = Math.max(peak, r.rt.hub.info(hello.connId)?.outboxBytes ?? 0);
		}
		expect(r.rt.hub.size()).toBe(0);
		expect(peak).toBeLessThan(MAX_OUTBOX_BYTES + 4096);
		expect(process.memoryUsage().rss - rssBefore).toBeLessThan(
			150 * 1024 * 1024,
		);
		slow.ws.resume();
		expect((await slow.closed(5000)).code).toBe(1013);
		// More events after the cut queue nothing for it.
		r.t.ctx.bus.publish([{ event }]);
		await sleep(50);
		expect(r.rt.hub.size()).toBe(0);
	}, 30_000);

	it("a healthy neighbour is unaffected by the slow one", async () => {
		const r = await bootRealtime({ hub: { overflowGraceMs: 10_000 } });
		const slow = await r.connect(r.bea.client);
		const healthy = await r.connect(r.ana);
		slow.ws.pause();
		const pad = "x".repeat(90);
		const event: LiveEvent = {
			type: "task",
			op: "updated",
			workspaceId: r.ws.id,
			projectId: r.open.id,
			taskId: pad,
			ref: pad,
			actorId: null,
			at: 1,
		};
		for (let batch = 0; batch < 600 && slow.closeInfo === null; batch++) {
			r.t.ctx.bus.publish(Array.from({ length: 100 }, () => ({ event })));
			await sleep(2);
			if (r.rt.hub.size() < 2) break;
		}
		await waitUntil(() => healthy.events().length > 1000);
		expect(healthy.closeInfo).toBeNull();
		slow.ws.resume();
	}, 30_000);
});
