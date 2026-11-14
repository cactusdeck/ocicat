import { describe, expect, it } from "vitest";
import { createFakeRealtime } from "../testing/realtimeHandlers";
import { server } from "../testing/server";

describe("spike: msw intercepts the WebSocket of jsdom", () => {
	it("connects, receives hello and closes", async () => {
		const rt = createFakeRealtime();
		server.use(rt.handler);
		const socket = new WebSocket("ws://localhost:3000/api/v1/realtime");
		const first = await new Promise<string>((resolve, reject) => {
			socket.onmessage = (e) => resolve(String(e.data));
			socket.onerror = () => reject(new Error("socket error"));
		});
		expect(JSON.parse(first)).toMatchObject({ kind: "hello", protocol: 1 });
		const closed = new Promise<void>((r) => {
			socket.onclose = () => r();
		});
		socket.close();
		await closed;
	});
});
