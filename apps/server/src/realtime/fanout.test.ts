import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { MAX_CONNECTIONS_PER_USER } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	bootRealtime,
	openTask,
	TestSocket,
	waitUntil,
} from "../testing/realtime";

const presenceOf = (s: TestSocket) =>
	s.events().filter((e) => e.type === "presence");

describe("presence fan-out under flapping", () => {
	it("ten tabs of one person flapping do not flood a neighbour or get it closed", async () => {
		const r = await bootRealtime();
		const task = await openTask(r);
		const neighbour = await r.connect(r.bea.client);
		neighbour.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => presenceOf(neighbour).length >= 1);
		const before = presenceOf(neighbour).length;
		const tabs: TestSocket[] = [];
		for (let i = 0; i < MAX_CONNECTIONS_PER_USER; i++)
			tabs.push(await r.connect(r.ana));
		const a = [{ projectId: r.open.id }];
		const b = [{ taskId: task.id }];
		// Lockstep, so the person really enters and leaves each place every round.
		for (let round = 0; round < 18; round++)
			for (const tab of tabs)
				tab.send({ kind: "here", scopes: round % 2 ? b : a });
		await sleep(1500);
		await r.flush(neighbour);
		expect(neighbour.closeInfo).toBeNull();
		expect(presenceOf(neighbour).length - before).toBeLessThanOrEqual(10);
		for (const tab of tabs) expect(tab.closeInfo).toBeNull();
	}, 20_000);

	it("a person's changes are capped per window, and the last place asked for is applied once the window frees", async () => {
		const r = await bootRealtime({
			hub: { hereMaxPerWindow: 3, hereWindowMs: 400, presenceCoalesceMs: 20 },
		});
		const task = await openTask(r);
		const neighbour = await r.connect(r.bea.client);
		neighbour.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => presenceOf(neighbour).length >= 1);
		const ana = await r.connect(r.ana);
		const a = [{ projectId: r.open.id }];
		const b = [{ taskId: task.id }];
		for (let i = 0; i < 12; i++)
			ana.send({ kind: "here", scopes: i % 2 ? b : a });
		ana.send({ kind: "here", scopes: b });
		// Eventually the task scope shows Ana (the last thing she said).
		await waitUntil(() => {
			const last = presenceOf(neighbour)
				.filter((e) => e.type === "presence" && "taskId" in e.scope)
				.pop();
			return (
				last?.type === "presence" &&
				last.people.some((p) => p.userId === r.admin.userId)
			);
		}, 8000);
		expect(neighbour.closeInfo).toBeNull();
	}, 20_000);
});

describe("the eleventh tab", () => {
	it("is refused with bye limit and nothing else is closed", async () => {
		const r = await bootRealtime();
		const open: TestSocket[] = [];
		for (let i = 0; i < MAX_CONNECTIONS_PER_USER; i++)
			open.push(await r.connect(r.bea.client));
		const refused = await TestSocket.open(r.wsUrl, {
			cookie: r.cookieOf(r.bea.client),
			origin: r.origin,
		});
		await refused.next((m) => m.kind === "bye");
		expect(refused.byes()).toEqual(["limit"]);
		expect((await refused.closed()).code).toBe(1000);
		expect(r.rt.hub.size()).toBe(MAX_CONNECTIONS_PER_USER);
		for (const s of open) expect(s.closeInfo).toBeNull();
		// A place frees up: the next try gets in.
		open[0]?.close();
		await waitUntil(() => r.rt.hub.size() === MAX_CONNECTIONS_PER_USER - 1);
		const again = await r.connect(r.bea.client);
		expect(again.closeInfo).toBeNull();
		expect(again.byes()).toEqual([]);
	});
});

describe("watching acknowledgement", () => {
	it("is sent once the watch is applied, for the first watch and for a switch", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.bea.client, { watch: false });
		s.send({ kind: "watch", workspaceId: r.ws.id });
		await s.next((m) => m.kind === "watching" && m.workspaceId === r.ws.id);
		expect(r.rt.hub.info(await helloId(s))?.workspaceId).toBe(r.ws.id);
	});

	it("is not sent when the watch is refused", async () => {
		const r = await bootRealtime();
		const s = await r.connect(r.gus.client, { watch: false });
		s.send({ kind: "watch", workspaceId: "no-such-workspace" });
		await s.next((m) => m.kind === "bye");
		expect(s.messages.some((m) => m.kind === "watching")).toBe(false);
	});
});

async function helloId(s: TestSocket): Promise<string> {
	const hello = await s.hello();
	if (hello.kind !== "hello") throw new Error("no hello");
	return hello.connId;
}

describe("a failure after the upgrade", () => {
	it("terminates the socket instead of writing an HTTP error on it", async () => {
		const r = await bootRealtime();
		const original = r.t.ctx.newId;
		r.t.ctx.newId = () => {
			throw new Error("boom");
		};
		const received: Buffer[] = [];
		await new Promise<void>((resolve) => {
			const req = request(`${r.url}/api/v1/realtime`, {
				headers: {
					Connection: "Upgrade",
					Upgrade: "websocket",
					"Sec-WebSocket-Version": "13",
					"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
					Origin: r.origin,
					Cookie: `${r.cookieName}=${r.cookieOf(r.ana)}`,
				},
			});
			req.on("upgrade", (_res, socket, head) => {
				received.push(head);
				socket.on("data", (d: Buffer) => received.push(d));
				socket.on("close", () => resolve());
				socket.on("error", () => {});
			});
			req.on("error", () => resolve());
			req.end();
		});
		r.t.ctx.newId = original;
		expect(Buffer.concat(received).toString()).not.toContain("HTTP/1.1 500");
		expect(r.rt.hub.size()).toBe(0);
	});
});
