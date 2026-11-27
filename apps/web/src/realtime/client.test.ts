import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { parseServerMessage } from "@cactusdeck/pulso-shared";
import { build } from "vite";
import { describe, expect, it, vi } from "vitest";
import {
	createRealtimeClient,
	parseMessage,
	type RealtimeStatus,
} from "./client";

/** Just enough WebSocket: the test opens, delivers and closes by hand. */
class FakeSocket {
	static all: FakeSocket[] = [];
	readyState = 0;
	sent: unknown[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	constructor(readonly url: string) {
		FakeSocket.all.push(this);
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {
		this.readyState = 3;
		this.onclose?.();
	}
	open() {
		this.readyState = 1;
		this.onopen?.();
	}
	say(message: object) {
		this.onmessage?.({ data: JSON.stringify(message) });
	}
	hello() {
		this.say({ kind: "hello", protocol: 1, connId: "c", serverTime: 1 });
	}
	drop() {
		this.readyState = 3;
		this.onclose?.();
	}
}

function setup(over: { random?: () => number } = {}) {
	FakeSocket.all = [];
	const statuses: RealtimeStatus[] = [];
	const waits: number[] = [];
	const due: Array<() => void> = [];
	const events: unknown[] = [];
	const onResync = vi.fn();
	const onBye = vi.fn();
	const onLimit = vi.fn();
	const onWatching = vi.fn();
	const client = createRealtimeClient({
		url: "ws://x/api/v1/realtime",
		socket: (url) => new FakeSocket(url) as unknown as WebSocket,
		random: over.random ?? (() => 1),
		setTimer: (fn, ms) => {
			waits.push(ms);
			due.push(fn);
			return due.length - 1;
		},
		clearTimer: (h) => {
			due[h as number] = () => {};
		},
		onStatus: (s) => statuses.push(s),
		onEvent: (e) => events.push(e),
		onResync,
		onBye,
		onLimit,
		onWatching,
	});
	const last = () => FakeSocket.all[FakeSocket.all.length - 1] as FakeSocket;
	const fire = () => due.pop()?.();
	return {
		client,
		statuses,
		waits,
		events,
		onResync,
		onBye,
		onLimit,
		onWatching,
		last,
		fire,
	};
}

describe("spike: the client against the fake channel's shape", () => {
	it("goes live on hello and watches the workspace as soon as the socket opens", () => {
		const { client, statuses, last } = setup();
		client.start("w1");
		expect(statuses).toEqual(["connecting"]);
		last().open();
		expect(last().sent).toEqual([{ kind: "watch", workspaceId: "w1" }]);
		last().hello();
		expect(statuses).toEqual(["connecting", "live"]);
	});
});

describe("messages", () => {
	it("answers ping with pong, passes events on and ignores what it does not know", () => {
		const { client, events, last } = setup();
		client.start("w1");
		last().open();
		last().hello();
		last().say({ kind: "ping" });
		expect(last().sent.at(-1)).toEqual({ kind: "pong" });
		const event = { type: "views", workspaceId: "w1", actorId: null, at: 1 };
		last().say({ kind: "event", event });
		last().say({ kind: "event", event: { type: "from-the-future" } });
		last().say({ kind: "whatever" });
		last().onmessage?.({ data: "not json" });
		expect(events).toEqual([event]);
	});

	it("reads what the shared parser reads (and nothing it rejects)", () => {
		const at = 5;
		const samples: unknown[] = [
			{ kind: "hello", protocol: 1, connId: "c1", serverTime: 1 },
			{ kind: "ping" },
			{ kind: "watching", workspaceId: "w" },
			{ kind: "watching" },
			{ kind: "bye", reason: "access" },
			{ kind: "bye", reason: "nope" },
			{
				kind: "event",
				event: {
					type: "task",
					op: "moved",
					workspaceId: "w",
					projectId: "p",
					taskId: "t",
					ref: "PUL-1",
					actorId: "u",
					at,
				},
			},
			{
				kind: "event",
				event: { type: "task", op: "moved", workspaceId: "w", at },
			},
			{
				kind: "event",
				event: {
					type: "comments",
					workspaceId: "w",
					projectId: "p",
					taskId: "t",
					ref: "PUL-1",
					actorId: null,
					at,
				},
			},
			{
				kind: "event",
				event: {
					type: "project",
					op: "statuses",
					workspaceId: "w",
					projectId: "p",
					actorId: null,
					at,
				},
			},
			{
				kind: "event",
				event: { type: "labels", workspaceId: "w", actorId: null, at },
			},
			{
				kind: "event",
				event: { type: "milestones", workspaceId: "w", actorId: null, at },
			},
			{
				kind: "event",
				event: { type: "notification", workspaceId: "w", unread: 3 },
			},
			{
				kind: "event",
				event: { type: "notification", workspaceId: "w" },
			},
			{ kind: "event", event: { type: "mcp", workspaceId: "w", at } },
			{ kind: "event", event: { type: "mcp", at } },
			{ kind: "event", event: { type: "me", workspaceId: "w", at } },
			{ kind: "event", event: { type: "me", at } },
			{
				kind: "event",
				event: {
					type: "subscription",
					workspaceId: "w",
					projectId: "p",
					taskId: null,
					at,
				},
			},
			{
				kind: "event",
				event: { type: "subscription", workspaceId: "w", taskId: "t", at },
			},
			{
				kind: "event",
				event: { type: "theme", workspaceId: "w", version: 4, at },
			},
			{ kind: "event", event: { type: "theme", workspaceId: "w", at } },
			{
				kind: "event",
				event: { type: "theme", workspaceId: "w", version: "4", at },
			},
			{ kind: "event", event: { type: "theme", version: 4, at } },
			{
				kind: "event",
				event: { type: "import", workspaceId: "w", importId: "i", at },
			},
			{ kind: "event", event: { type: "import", workspaceId: "w", at } },
			{ kind: "event", event: { type: "import", importId: "i", at } },
			{
				kind: "event",
				event: {
					type: "presence",
					scope: { projectId: "p" },
					people: [{ userId: "u", since: 1 }],
				},
			},
			{
				kind: "event",
				event: {
					type: "ext",
					ext: "sample",
					name: "notes",
					workspaceId: "w",
					projectId: "p",
					ids: ["n1", "n2"],
					at,
				},
			},
			{
				kind: "event",
				event: {
					type: "ext",
					ext: "sample",
					name: "notes",
					workspaceId: "w",
					ids: [],
					at,
				},
			},
			{
				kind: "event",
				event: {
					type: "ext",
					ext: "Sample",
					name: "n",
					workspaceId: "w",
					ids: [],
					at,
				},
			},
			{
				kind: "event",
				event: {
					type: "ext",
					ext: "sample",
					name: "",
					workspaceId: "w",
					ids: [],
					at,
				},
			},
			{
				kind: "event",
				event: {
					type: "ext",
					ext: "sample",
					name: "x".repeat(65),
					workspaceId: "w",
					ids: [],
					at,
				},
			},
			{
				kind: "event",
				event: { type: "ext", ext: "sample", name: "n", workspaceId: "w", at },
			},
			{
				kind: "event",
				event: {
					type: "ext",
					ext: "sample",
					name: "n",
					workspaceId: "w",
					ids: Array.from({ length: 201 }, (_, i) => `i${i}`),
					at,
				},
			},
			{
				kind: "event",
				event: { type: "ext", ext: "sample", name: "n", ids: [], at },
			},
			{ kind: "event", event: { type: "future" } },
			{ kind: "nope" },
		];
		for (const sample of samples) {
			expect(parseMessage(JSON.stringify(sample))?.kind).toBe(
				parseServerMessage(sample)?.kind,
			);
		}
	});
});

describe("reconnecting", () => {
	it("waits 1 s, 2 s, 4 s … up to 30 s and starts again after a hello", () => {
		const { client, waits, last, fire } = setup();
		client.start("w1");
		for (let i = 0; i < 8; i++) {
			last().drop();
			fire();
		}
		expect(waits).toEqual([
			1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000,
		]);
		last().open();
		last().hello();
		last().drop();
		expect(waits.at(-1)).toBe(1000);
	});

	it("adds chance: between half and the whole wait", () => {
		const low = setup({ random: () => 0 });
		low.client.start("w1");
		low.last().drop();
		expect(low.waits).toEqual([500]);
	});

	it("asks for everything again when it comes back, not on the first connection", () => {
		const { client, onResync, last, fire } = setup();
		client.start("w1");
		last().open();
		last().hello();
		expect(onResync).not.toHaveBeenCalled();
		last().drop();
		fire();
		last().open();
		last().hello();
		expect(onResync).toHaveBeenCalledTimes(1);
	});

	it("watches again, and says where the tab is, after reconnecting", () => {
		const { client, last, fire } = setup();
		client.start("w1");
		client.here([{ projectId: "p1" }]);
		last().open();
		expect(last().sent).toEqual([
			{ kind: "watch", workspaceId: "w1" },
			{ kind: "here", scopes: [{ projectId: "p1" }] },
		]);
		last().hello();
		last().drop();
		fire();
		last().open();
		expect(last().sent).toEqual([
			{ kind: "watch", workspaceId: "w1" },
			{ kind: "here", scopes: [{ projectId: "p1" }] },
		]);
	});

	it("retries after any close without a bye, shutdown included", () => {
		const { client, waits, last, fire, statuses } = setup();
		client.start("w1");
		last().open();
		last().hello();
		last().say({ kind: "bye", reason: "shutdown" });
		last().drop();
		expect(statuses.at(-1)).toBe("offline");
		expect(waits).toEqual([1000]);
		fire();
		expect(statuses.at(-1)).toBe("connecting");
	});

	it("`bye access` or `session` ends it: no retry until asked", () => {
		for (const reason of ["access", "session"] as const) {
			const { client, waits, onBye, last } = setup();
			client.start("w1");
			last().open();
			last().hello();
			last().say({ kind: "bye", reason });
			last().drop();
			expect(onBye).toHaveBeenCalledWith(reason);
			expect(waits).toEqual([]);
			client.retry();
			expect(FakeSocket.all).toHaveLength(2);
		}
	});

	it("`bye limit` (the tab was refused) stays down: no retry loop, until asked", () => {
		const { client, waits, onLimit, onBye, last, statuses } = setup();
		client.start("w1");
		last().open();
		last().say({ kind: "bye", reason: "limit" });
		last().drop();
		expect(onLimit).toHaveBeenCalledTimes(1);
		expect(onBye).not.toHaveBeenCalled();
		expect(waits).toEqual([]);
		expect(statuses.at(-1)).toBe("offline");
		expect(FakeSocket.all).toHaveLength(1);
		client.retry();
		expect(FakeSocket.all).toHaveLength(2);
	});

	it("`retry` connects now and `stop` closes for good", () => {
		const { client, waits, last, statuses } = setup();
		client.start("w1");
		last().drop();
		expect(waits).toEqual([1000]);
		client.retry();
		expect(FakeSocket.all).toHaveLength(2);
		expect(statuses.at(-1)).toBe("connecting");
		client.stop();
		expect(statuses.at(-1)).toBe("offline");
		expect(FakeSocket.all).toHaveLength(2);
		expect(waits).toEqual([1000]);
	});

	it("another workspace is a new watch on the same socket", () => {
		const { client, last } = setup();
		client.start("w1");
		last().open();
		client.watch("w2");
		expect(last().sent.at(-1)).toEqual({ kind: "watch", workspaceId: "w2" });
		expect(FakeSocket.all).toHaveLength(1);
	});
});

describe("watching acknowledgement", () => {
	it("tells when the watch was applied, with the time it was sent, on the first connection", () => {
		vi.useFakeTimers();
		vi.setSystemTime(1000);
		try {
			const { client, onWatching, last } = setup();
			client.start("w1");
			last().open();
			last().hello();
			vi.setSystemTime(1500);
			last().say({ kind: "watching", workspaceId: "w1" });
			expect(onWatching).toHaveBeenCalledWith(1000);
		} finally {
			vi.useRealTimers();
		}
	});

	it("is not needed after a reconnection (everything is asked again anyway)", () => {
		const { client, onResync, onWatching, last, fire } = setup();
		client.start("w1");
		last().open();
		last().hello();
		last().say({ kind: "watching", workspaceId: "w1" });
		last().drop();
		fire();
		last().open();
		last().hello();
		last().say({ kind: "watching", workspaceId: "w1" });
		expect(onResync).toHaveBeenCalledTimes(1);
		expect(onWatching).toHaveBeenCalledTimes(1);
	});

	it("comes again after switching workspace; one for another workspace is ignored", () => {
		const { client, onWatching, last } = setup();
		client.start("w1");
		last().open();
		last().hello();
		last().say({ kind: "watching", workspaceId: "w1" });
		client.watch("w2");
		last().say({ kind: "watching", workspaceId: "w1" });
		expect(onWatching).toHaveBeenCalledTimes(1);
		last().say({ kind: "watching", workspaceId: "w2" });
		expect(onWatching).toHaveBeenCalledTimes(2);
	});
});

describe("size", () => {
	it("the client weighs less than 4 KB gzip (minified, without its imports of React or zod)", async () => {
		// vitest runs from apps/web
		const entry = resolve(process.cwd(), "src/realtime/client.ts");
		const result = await build({
			logLevel: "silent",
			configFile: false,
			build: {
				write: false,
				minify: true,
				target: "es2022",
				lib: {
					entry,
					formats: ["es"],
				},
			},
		});
		const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) =>
			"output" in r ? r.output : [],
		);
		const code = outputs.map((o) => ("code" in o ? o.code : "")).join("\n");
		expect(code).not.toMatch(/zod/i);
		const bytes = gzipSync(code).length;
		expect(bytes).toBeLessThan(4096);
	});
});
