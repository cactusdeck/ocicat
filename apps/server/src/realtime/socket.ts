import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Http2SecureServer, Http2Server } from "node:http2";
import type { Duplex } from "node:stream";
import { authenticateToken, type Ctx, resolveSession } from "@ocicat/core";
import { MAX_FRAME_BYTES, OcicatError, thrownMessage } from "@ocicat/shared";
import type { Context } from "hono";
import { parse as parseCookie } from "hono/utils/cookie";
import { type RawData, WebSocketServer } from "ws";
import type { Config } from "../config";
import { bearerOf } from "../http/bearer";
import { clientIp, type TrustProxy } from "../http/clientIp";
import type { Limits } from "../http/limits";
import { sessionCookieName } from "../http/session";
import type { Intake } from "../intake";
import { linkFor } from "./connection";
import { createHub, type Hub, type HubOptions, type Identity } from "./hub";

export const REALTIME_PATH = "/api/v1/realtime";

/** Who is behind an upgrade request, or null: a Bearer token or the session cookie. */
export type Authenticate = (req: IncomingMessage) => Promise<Identity | null>;

/** `cookieName`: the installation's (`sessionCookieName`); no other is read. */
export function cookieAuthenticator(
	ctx: Ctx,
	cookieName: string,
): Authenticate {
	return async (req) => {
		const token = sessionCookieOf(req, cookieName);
		if (!token) return null;
		const resolved = await resolveSession(ctx, token);
		if (resolved?.actor.kind !== "user") return null;
		const { userId, sessionId } = resolved.actor;
		if (!sessionId) return null;
		return { userId, sessionId };
	};
}

/**
 * The caller's address of an upgrade, read as the REST API reads it (the
 * upgrade never passes through Hono, so its context is stood in for).
 */
function upgradeIp(req: IncomingMessage, trustProxy: TrustProxy): string {
	const stand = {
		env: { incoming: req },
		req: {
			header: (name: string) => {
				const value = req.headers[name.toLowerCase()];
				return Array.isArray(value) ? value.join(", ") : value;
			},
		},
	};
	return clientIp(stand as unknown as Context, trustProxy);
}

/**
 * The same checks as the REST API: a valid token is as good as it is there, and
 * opening a connection counts one hit in its 600 a minute; a token that fails
 * counts in the address's failed tokens, shared with the REST API (over either
 * limit the upgrade is refused 429). Never logs the token.
 */
export function bearerAuthenticator(
	ctx: Ctx,
	limits: Pick<Limits, "token" | "badBearer">,
	trustProxy: TrustProxy,
): Authenticate {
	return async (req) => {
		const raw = bearerOf(req.headers.authorization);
		if (raw === null) return null;
		const found = await authenticateToken(ctx, raw, ctx.now(), { via: "api" });
		if (found?.actor.kind !== "user" || !found.actor.token) {
			limits.badBearer.hit(upgradeIp(req, trustProxy));
			return null;
		}
		limits.token.hit(found.actor.token.id);
		return {
			userId: found.actor.userId,
			token: found.actor.token,
			// Bound to this secret: a rotated token closes the connection.
			tokenHash: await ctx.sha256(raw),
		};
	};
}

function sessionCookieOf(
	req: IncomingMessage,
	cookieName: string,
): string | undefined {
	const header = req.headers.cookie;
	return header ? parseCookie(header, cookieName)[cookieName] : undefined;
}

/** Bearer when the request carries one, else the cookie `cookieName`. */
export function defaultAuthenticator(
	ctx: Ctx,
	limits: Pick<Limits, "token" | "badBearer">,
	cookieName: string,
	trustProxy: TrustProxy,
): Authenticate {
	const byBearer = bearerAuthenticator(ctx, limits, trustProxy);
	const byCookie = cookieAuthenticator(ctx, cookieName);
	return (req) =>
		bearerOf(req.headers.authorization) !== null
			? byBearer(req)
			: byCookie(req);
}

/**
 * Same rule as `originCheck` for state-changing requests (an upgrade is a GET,
 * so that middleware never sees it): an `Origin` must be the public URL; none
 * is accepted only when the request carries no cookie (and then it fails to
 * authenticate unless a later plan adds another credential).
 */
export function originAllowed(req: IncomingMessage, config: Config): boolean {
	// A Bearer connection has no cookie (the upgrade refuses the mix): nothing to forge.
	if (bearerOf(req.headers.authorization) !== null) return true;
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

/** Answers and closes: a peer that keeps its side open does not keep the connection. */
/** A refusal for going over the rate limit; `false` for anything that cannot be read. */
function isRateLimited(err: unknown): boolean {
	try {
		return err instanceof OcicatError && err.code === "rate_limited";
	} catch {
		return false;
	}
}

function refuse(socket: Duplex, status: number, text: string): void {
	socket.end(
		`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
		() => socket.destroy(),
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
	/** The app's limiters: a Bearer connection counts in the token's, a failed one in the address's. */
	limits: Pick<Limits, "token" | "badBearer">;
	hub?: HubOptions;
	authenticate?: Authenticate;
	/** Shutdown's switch: once it refuses, no upgrade is taken. */
	intake?: Intake;
}): Realtime {
	const { server, ctx, config } = args;
	const hub = createHub(ctx, args.hub);
	ctx.bus = hub.bus;
	const cookieName = sessionCookieName(config.publicUrl);
	const authenticate =
		args.authenticate ??
		defaultAuthenticator(ctx, args.limits, cookieName, config.trustProxy);
	const wss = new WebSocketServer({
		noServer: true,
		maxPayload: MAX_FRAME_BYTES,
		clientTracking: false,
		perMessageDeflate: false,
	});
	let stopping = false;
	let stopped: Promise<void> | null = null;
	const refusing = () => stopping || args.intake?.refusing() === true;

	const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		// An aborted handshake must not crash the process.
		socket.on("error", () => {});
		const path = (req.url ?? "").split("?")[0];
		if (path !== REALTIME_PATH) return refuse(socket, 404, "Not Found");
		if (req.method !== "GET") return refuse(socket, 405, "Method Not Allowed");
		if (refusing()) return refuse(socket, 503, "Service Unavailable");
		if (
			req.rawHeaders.filter(
				(h, i) => i % 2 === 0 && h.toLowerCase() === "authorization",
			).length > 1
		)
			return refuse(socket, 400, "Bad Request");
		if (
			bearerOf(req.headers.authorization) !== null &&
			sessionCookieOf(req, cookieName) !== undefined
		)
			return refuse(socket, 400, "Bad Request");
		if (!originAllowed(req, config)) return refuse(socket, 403, "Forbidden");
		authenticate(req)
			.then((identity) => {
				if (!identity) return refuse(socket, 401, "Unauthorized");
				if (refusing()) return refuse(socket, 503, "Service Unavailable");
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
						ctx.log.warn(`live open failed: ${thrownMessage(err)}`);
						ws.terminate();
					}
				});
			})
			.catch((err: unknown) => {
				if (isRateLimited(err)) return refuse(socket, 429, "Too Many Requests");
				ctx.log.warn(`live upgrade failed: ${thrownMessage(err)}`);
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
