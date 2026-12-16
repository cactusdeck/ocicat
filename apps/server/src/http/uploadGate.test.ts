import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createUploadGate, type UploadOwner } from "./uploadGate";

/** A gate behind one route whose uploads stay open until `release()`. */
function rig() {
	const gate = createUploadGate();
	const waiting: (() => void)[] = [];
	const app = new Hono();
	app.post("/up", async (c) => {
		const owner: UploadOwner = {
			userId: c.req.query("user"),
			workspaceId: c.req.query("ws") ?? null,
		};
		const done = await gate.stream(
			c,
			owner,
			1024,
			() => new Promise<string>((resolve) => waiting.push(() => resolve("ok"))),
		);
		return done instanceof Response ? done : c.text(done, 201);
	});
	const started: Promise<Response>[] = [];
	return {
		/** Starts an upload; resolves with its status once it is answered. */
		start(user: string, ws?: string) {
			const q = new URLSearchParams({ user, ...(ws ? { ws } : {}) });
			const res = Promise.resolve(
				app.request(`/up?${q}`, { method: "POST", body: "x" }),
			);
			started.push(res);
			return res;
		},
		/** Status of an upload that is refused at once (it never waits). */
		async refused(user: string, ws?: string) {
			return (await this.start(user, ws)).status;
		},
		async release() {
			for (const go of waiting.splice(0)) go();
			await Promise.all(started.splice(0));
		},
		running: () => waiting.length,
	};
}

/** Lets the started requests reach the gate. */
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("upload gate", () => {
	it("one person holds at most 2 of the 4 slots", async () => {
		const r = rig();
		void r.start("ana");
		void r.start("ana");
		await settle();
		expect(r.running()).toBe(2);
		expect(await r.refused("ana")).toBe(429);
		void r.start("bob");
		void r.start("eva");
		await settle();
		expect(r.running()).toBe(4);
		// The whole process still holds 4 at most.
		expect(await r.refused("max")).toBe(429);
		await r.release();
		void r.start("ana");
		await settle();
		expect(r.running()).toBe(1);
		await r.release();
	});

	it("one workspace holds at most 3 of the 4 slots: the others always keep one", async () => {
		const r = rig();
		void r.start("ana", "w1");
		void r.start("bob", "w1");
		void r.start("eva", "w1");
		await settle();
		expect(r.running()).toBe(3);
		expect(await r.refused("max", "w1")).toBe(429);
		void r.start("zoe", "w2");
		await settle();
		expect(r.running()).toBe(4);
		await r.release();
		expect(r.running()).toBe(0);
	});
});
