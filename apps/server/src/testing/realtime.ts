import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createTask, listStatuses, moveTask } from "@cactusdeck/pulso-core";
import type { LiveEvent, ServerMessage } from "@cactusdeck/pulso-shared";
import { serve } from "@hono/node-server";
import { afterEach } from "vitest";
import WebSocket from "ws";
import type { Config } from "../config";
import { sessionCookieName } from "../http/session";
import {
	attachRealtime,
	type Realtime,
	type RealtimeOptions,
} from "../realtime/socket";
import { TEST_SESSION_COOKIE } from "./client";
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
		opts: {
			/** A session token, sent as the cookie `cookieName` (by default the test app's). */
			cookie?: string;
			cookieName?: string;
			/** The whole `Cookie` header, as written (`cookie` is then ignored). */
			cookieHeader?: string;
			bearer?: string;
			origin?: string | null;
			autoPong?: boolean;
		} = {},
	): Promise<TestSocket> {
		return new Promise((resolve, reject) => {
			const headers: Record<string, string> = {};
			if (opts.cookieHeader !== undefined) headers.cookie = opts.cookieHeader;
			else if (opts.cookie)
				headers.cookie = `${opts.cookieName ?? TEST_SESSION_COOKIE}=${opts.cookie}`;
			if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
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

	/** Every event seen, without the `flush` sentinels. */
	events(): LiveEvent[] {
		return this.messages.flatMap((m) =>
			m.kind === "event" && !isSentinel(m.event) ? [m.event] : [],
		);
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

	/** Resolves once the server has handled everything this socket sent before (it answers a repeated `watch`). */
	async fence(workspaceId: string, ms = 3000): Promise<void> {
		const acks = () =>
			this.messages.filter((m) => m.kind === "watching").length;
		const seen = acks();
		this.send({ kind: "watch", workspaceId });
		const deadline = Date.now() + ms;
		while (acks() === seen) {
			if (this.closeInfo || Date.now() > deadline)
				throw new Error("the server did not answer the fence");
			await sleep(5);
		}
	}

	hasSentinel(at: number): boolean {
		return this.messages.some(
			(m) => m.kind === "event" && "at" in m.event && m.event.at === at,
		);
	}

	close(): void {
		if (this.ws.readyState < 2) this.ws.close();
	}
}

/** Events with this `at` or more are `flush` sentinels, never part of what a test asserts. */
const SENTINEL_AT = 9_000_000_000_000_000;
const isSentinel = (event: LiveEvent): boolean =>
	event.type === "labels" && event.at >= SENTINEL_AT;
let sentinelCount = 0;

const sockets: TestSocket[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const s of sockets.splice(0)) s.ws.terminate();
	for (const fn of cleanups.splice(0).reverse()) await fn();
});

export type RealtimeBoot = Work & {
	rt: Realtime;
	/** How many connections the server holds right now. */
	connections(): Promise<number>;
	url: string;
	port: number;
	/** `ws://` URL of the endpoint. */
	wsUrl: string;
	origin: string;
	/** The session cookie's name for this app's public URL. */
	cookieName: string;
	cookieOf(client: { cookies: Map<string, string> }): string;
	/**
	 * Proof that nothing more is on its way to these sockets: each one first
	 * round-trips a message (so what it sent was handled), then a sentinel event
	 * published afterwards reaches all of them; every delivery queued before it,
	 * in their ordered queues, has gone out by then. Replaces fixed waits before
	 * "nothing arrived" assertions. Sockets must be watching and able to read the workspace.
	 */
	flush(...sockets: TestSocket[]): Promise<void>;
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
	options: RealtimeOptions & { config?: Partial<Config> } = {},
): Promise<RealtimeBoot> {
	const { config, ...realtime } = options;
	const w = await bootWork(config);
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
		limits: w.t.limits,
		intake: w.t.intake,
		...realtime,
		hub: { schedule: () => () => {}, ...realtime.hub },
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
	const cookieName = sessionCookieName(w.t.config.publicUrl);
	const cookieOf = (client: { cookies: Map<string, string> }) =>
		client.cookies.get(cookieName) ?? "";
	return {
		...w,
		rt,
		connections: () =>
			new Promise((resolve) =>
				server.getConnections((_err, count) => resolve(count)),
			),
		url: `http://127.0.0.1:${port}`,
		port,
		wsUrl,
		origin,
		cookieName,
		cookieOf,
		async flush(...socks) {
			for (const s of socks) await s.fence(w.ws.id);
			const at = SENTINEL_AT + ++sentinelCount;
			w.t.ctx.bus.publish([
				{
					event: {
						type: "labels",
						workspaceId: w.ws.id,
						projectId: null,
						actorId: null,
						at,
					},
				},
			]);
			await waitUntil(() => socks.every((s) => s.hasSentinel(at)));
		},
		async connect(who, opts = {}) {
			const s = await TestSocket.open(wsUrl, {
				cookie: cookieOf(who),
				cookieName,
				origin: opts.origin === undefined ? origin : opts.origin,
				...(opts.autoPong === undefined ? {} : { autoPong: opts.autoPong }),
			});
			const hello = await s.hello();
			if (opts.watch === false || hello.kind !== "hello") return s;
			s.send({ kind: "watch", workspaceId: w.ws.id });
			await s.next((m) => m.kind === "watching" && m.workspaceId === w.ws.id);
			return s;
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
