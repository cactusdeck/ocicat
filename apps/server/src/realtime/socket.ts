import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Http2SecureServer, Http2Server } from "node:http2";
import type { Duplex } from "node:stream";
import { type Ctx, resolveSession } from "@cactusdeck/pulso-core";
import { MAX_FRAME_BYTES } from "@cactusdeck/pulso-shared";
import { parse as parseCookie } from "hono/utils/cookie";
import { type RawData, WebSocketServer } from "ws";
import type { Config } from "../config";
import { SESSION_COOKIE } from "../http/session";
import { linkFor } from "./connection";
import { createHub, type Hub, type HubOptions, type Identity } from "./hub";

export const REALTIME_PATH = "/api/v1/realtime";

/**
 * Who is behind an upgrade request, or null. Today: the session cookie. The
 * MCP plan adds `Authorization: Bearer` here and nowhere else.
 */
export type Authenticate = (req: IncomingMessage) => Promise<Identity | null>;

export function cookieAuthenticator(ctx: Ctx): Authenticate {
	return async (req) => {
		const header = req.headers.cookie;
		const token = header ? parseCookie(header)[SESSION_COOKIE] : undefined;
		if (!token) return null;
		const resolved = await resolveSession(ctx, token);
		if (resolved?.actor.kind !== "user") return null;
		const { userId, sessionId } = resolved.actor;
		if (!sessionId) return null;
		return { userId, sessionId };
	};
}

/**
 * Same rule as `originCheck` for state-changing requests (an upgrade is a GET,
 * so that middleware never sees it): an `Origin` must be the public URL; none
 * is accepted only when the request carries no cookie (and then it fails to
 * authenticate unless a later plan adds another credential).
 */
export function originAllowed(req: IncomingMessage, config: Config): boolean {
	const origin = req.headers.origin;
	if (origin === undefined) return req.headers.cookie === undefined;
	return origin === config.publicUrl;
}

export interface RealtimeOptions {
	hub?: HubOptions;
	authenticate?: Authenticate;
}

export interface Realtime {
	hub: Hub;
	/** Stops accepting upgrades, says `bye shutdown` to every socket and closes them. Safe to call twice. */
	stop(): Promise<void>;
}

type Listening = HttpServer | Http2Server | Http2SecureServer;

function refuse(socket: Duplex, status: number, text: string): void {
	socket.end(
		`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
	);
}

const asBuffer = (data: RawData): Buffer =>
	Buffer.isBuffer(data)
		? data
		: Array.isArray(data)
			? Buffer.concat(data)
			: Buffer.from(data);

/**
 * Serves `GET /api/v1/realtime` as a WebSocket upgrade on the HTTP server and
 * makes the hub the live-event bus (`ctx.bus`). The socket is as closed as the
 * API: a valid session and the public Origin are checked before the upgrade.
 */
export function attachRealtime(args: {
	server: Listening;
	ctx: Ctx;
	config: Config;
	hub?: HubOptions;
	authenticate?: Authenticate;
}): Realtime {
	const { server, ctx, config } = args;
	const hub = createHub(ctx, args.hub);
	ctx.bus = hub.bus;
	const authenticate = args.authenticate ?? cookieAuthenticator(ctx);
	const wss = new WebSocketServer({
		noServer: true,
		maxPayload: MAX_FRAME_BYTES,
		clientTracking: false,
		perMessageDeflate: false,
	});
	let stopping = false;
	let stopped: Promise<void> | null = null;

	const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		// An aborted handshake must not crash the process.
		socket.on("error", () => {});
		const path = (req.url ?? "").split("?")[0];
		if (path !== REALTIME_PATH) return refuse(socket, 404, "Not Found");
		if (req.method !== "GET") return refuse(socket, 405, "Method Not Allowed");
		if (stopping) return refuse(socket, 503, "Service Unavailable");
		if (!originAllowed(req, config)) return refuse(socket, 403, "Forbidden");
		authenticate(req)
			.then((identity) => {
				if (!identity) return refuse(socket, 401, "Unauthorized");
				if (stopping) return refuse(socket, 503, "Service Unavailable");
				if (socket.destroyed) return;
				wss.handleUpgrade(req, socket, head, (ws) => {
					// Past the upgrade the socket speaks WebSocket: a failure here ends it, never an HTTP error.
					ws.on("error", () => ws.terminate());
					try {
						const handle = hub.open(linkFor(ws, req.socket), identity);
						ws.on("message", (data, isBinary) =>
							handle.message(asBuffer(data), isBinary),
						);
						ws.on("close", () => handle.closed());
					} catch (err) {
						ctx.log.warn(
							`live open failed: ${err instanceof Error ? err.message : String(err)}`,
						);
						ws.terminate();
					}
				});
			})
			.catch((err: unknown) => {
				ctx.log.warn(
					`live upgrade failed: ${err instanceof Error ? err.message : String(err)}`,
				);
				refuse(socket, 500, "Internal Server Error");
			});
	};
	server.on("upgrade", onUpgrade);

	return {
		hub,
		stop() {
			stopping = true;
			stopped ??= hub.closeAll("shutdown").then(() => {
				// The upgrade listener stays: late requests get a 503, not a plain GET.
				wss.close();
			});
			return stopped;
		},
	};
}
