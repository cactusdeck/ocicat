import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createTask, listStatuses, moveTask } from "@cactusdeck/pulso-core";
import type { LiveEvent, ServerMessage } from "@cactusdeck/pulso-shared";
import { serve } from "@hono/node-server";
import { afterEach } from "vitest";
import WebSocket from "ws";
import {
	attachRealtime,
	type Realtime,
	type RealtimeOptions,
} from "../realtime/socket";
import { bootWork } from "./work";

type Work = Awaited<ReturnType<typeof bootWork>>;

/** A real `ws` client that records everything the server sends. */
export class TestSocket {
	readonly messages: ServerMessage[] = [];
	closeInfo: { code: number; reason: string } | null = null;
	private readonly listeners = new Set<() => void>();
	private constructor(readonly ws: WebSocket) {
		ws.on("message", (data, isBinary) => {
			if (isBinary) return;
			this.messages.push(JSON.parse(data.toString()) as ServerMessage);
			for (const l of [...this.listeners]) l();
		});
		ws.on("close", (code, reason) => {
			this.closeInfo = { code, reason: reason.toString() };
			for (const l of [...this.listeners]) l();
		});
		ws.on("error", () => {});
	}

	/** Resolves when open; rejects with `{ status }` when the upgrade is refused. */
	static open(
		url: string,
		opts: { cookie?: string; origin?: string | null; autoPong?: boolean } = {},
	): Promise<TestSocket> {
		return new Promise((resolve, reject) => {
			const headers: Record<string, string> = {};
			if (opts.cookie) headers.cookie = `pulso_session=${opts.cookie}`;
			const ws = new WebSocket(url, {
				headers,
				...(opts.origin ? { origin: opts.origin } : {}),
			});
			const sock = new TestSocket(ws);
			sockets.push(sock);
			if (opts.autoPong !== false)
				sock.listeners.add(() => {
					const last = sock.messages[sock.messages.length - 1];
					if (last?.kind === "ping" && sock.pinged !== sock.messages.length) {
						sock.pinged = sock.messages.length;
						sock.send({ kind: "pong" });
					}
				});
			ws.once("open", () => resolve(sock));
			ws.once("unexpected-response", (_req, res) => {
				res.resume();
				reject(Object.assign(new Error("refused"), { status: res.statusCode }));
			});
			ws.once("error", (err) => {
				if (!sock.ws.readyState) reject(err);
			});
		});
	}
	private pinged = 0;

	send(value: unknown): void {
		this.ws.send(typeof value === "string" ? value : JSON.stringify(value));
	}

	/** Waits until a message matching `pred` is in `messages` (already there counts). */
	async next(
		pred: (m: ServerMessage) => boolean,
		ms = 2000,
	): Promise<ServerMessage> {
		const deadline = Date.now() + ms;
		for (;;) {
			const found = this.messages.find(pred);
			if (found) return found;
			if (this.closeInfo || Date.now() > deadline)
				throw new Error(
					`no matching message (closed=${JSON.stringify(this.closeInfo)}): ${JSON.stringify(this.messages)}`,
				);
			await new Promise<void>((resolve) => {
				const done = () => {
					this.listeners.delete(done);
					clearTimeout(timer);
					resolve();
				};
				const timer = setTimeout(done, 50);
				this.listeners.add(done);
			});
		}
	}

	hello() {
		return this.next((m) => m.kind === "hello");
	}

	events(): LiveEvent[] {
		return this.messages.flatMap((m) => (m.kind === "event" ? [m.event] : []));
	}
	eventsOf(type: LiveEvent["type"]): LiveEvent[] {
		return this.events().filter((e) => e.type === type);
	}
	byes() {
		return this.messages.flatMap((m) => (m.kind === "bye" ? [m.reason] : []));
	}

	async closed(ms = 2000): Promise<{ code: number; reason: string }> {
		const deadline = Date.now() + ms;
		while (!this.closeInfo) {
			if (Date.now() > deadline) throw new Error("socket did not close");
			await sleep(10);
		}
		return this.closeInfo;
	}

	/** Lets pending deliveries settle, then returns the events seen so far. */
	async settle(ms = 150): Promise<LiveEvent[]> {
		await sleep(ms);
		return this.events();
	}

	close(): void {
		if (this.ws.readyState < 2) this.ws.close();
	}
}

const sockets: TestSocket[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const s of sockets.splice(0)) s.ws.terminate();
	for (const fn of cleanups.splice(0).reverse()) await fn();
});

export type RealtimeBoot = Work & {
	rt: Realtime;
	url: string;
	port: number;
	/** `ws://` URL of the endpoint. */
	wsUrl: string;
	origin: string;
	cookieOf(client: { cookies: Map<string, string> }): string;
	connect(
		who: { cookies: Map<string, string> },
		opts?: { origin?: string | null; autoPong?: boolean; watch?: boolean },
	): Promise<TestSocket>;
};

/**
 * `bootWork()` plus a real HTTP server on a free port with the realtime
 * endpoint attached. The hub gets no timers: tests call `rt.hub.heartbeat()`
 * and `rt.hub.revalidate()` themselves and move time with `ctx.advance`.
 */
export async function bootRealtime(
	options: RealtimeOptions = {},
): Promise<RealtimeBoot> {
	const w = await bootWork();
	const server = serve({
		fetch: w.t.app.fetch,
		port: 0,
		hostname: "127.0.0.1",
	});
	await new Promise<void>((resolve) => server.once("listening", resolve));
	const port = (server.address() as AddressInfo).port;
	const rt = attachRealtime({
		server,
		ctx: w.t.ctx,
		config: w.t.config,
		...options,
		hub: { schedule: () => () => {}, ...options.hub },
	});
	cleanups.push(async () => {
		await rt.stop();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			if ("closeAllConnections" in server) server.closeAllConnections();
		});
	});
	const origin = w.t.config.publicUrl;
	const wsUrl = `ws://127.0.0.1:${port}/api/v1/realtime`;
	const cookieOf = (client: { cookies: Map<string, string> }) =>
		client.cookies.get("pulso_session") ?? "";
	return {
		...w,
		rt,
		url: `http://127.0.0.1:${port}`,
		port,
		wsUrl,
		origin,
		cookieOf,
		async connect(who, opts = {}) {
			const s = await TestSocket.open(wsUrl, {
				cookie: cookieOf(who),
				origin: opts.origin === undefined ? origin : opts.origin,
				...(opts.autoPong === undefined ? {} : { autoPong: opts.autoPong }),
			});
			const hello = await s.hello();
			if (opts.watch === false || hello.kind !== "hello") return s;
			s.send({ kind: "watch", workspaceId: w.ws.id });
			for (let i = 0; i < 200; i++) {
				if (rt.hub.info(hello.connId)?.workspaceId === w.ws.id) return s;
				await sleep(10);
			}
			throw new Error("watch was not applied");
		},
	};
}

const toggles = new Map<string, number>();

/** Moves a task to a different status each call (so every call announces). */
export async function flipTask(
	w: Work,
	projectId: string,
	taskId: string,
): Promise<void> {
	const statuses = await listStatuses(w.t.ctx, w.admin, projectId);
	const n = (toggles.get(taskId) ?? 0) + 1;
	toggles.set(taskId, n);
	const target = statuses[n % 2 === 1 ? statuses.length - 1 : 0];
	if (!target) throw new Error("project has no statuses");
	await moveTask(w.t.ctx, w.admin, taskId, { statusId: target.id });
}

export async function openTask(w: Work, title = "Una tarea") {
	return createTask(w.t.ctx, w.admin, { projectId: w.open.id, title });
}

/** Polls `check` until it is true (default 3 s), else throws. */
export async function waitUntil(
	check: () => boolean,
	ms = 3000,
): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("condition not met in time");
		await sleep(10);
	}
}
