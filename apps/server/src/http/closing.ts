import type { ServerResponse } from "node:http";
import { appNameOf, type Ctx } from "@cactusdeck/pulso-core";
import type { Context, MiddlewareHandler } from "hono";
import type { Intake } from "../intake";
import { errorIn } from "./errors";

/**
 * What a request gets once Pulso takes none: never healthy, never cached, and
 * its connection closes so that it does not hold `server.close()`. `app` is
 * what the app is called (`appNameOf`).
 */
export const closingResponse = (c: Context, app: string): Response =>
	errorIn(
		c,
		503,
		"unavailable",
		{ es: `${app} se está cerrando`, en: `${app} is shutting down` },
		undefined,
		{ "cache-control": "no-store", connection: "close" },
	);

type Socket = ServerResponse["req"]["socket"];

/**
 * Who waits for each socket's `close`: one listener per socket, however many
 * pipelined answers wait on it (anyone may pipeline 16 requests without an account).
 */
const socketWaiters = new WeakMap<Socket, Set<() => void>>();

/** Calls `over` once `socket` closes; the returned function stops waiting. */
function onSocketClose(socket: Socket, over: () => void): () => void {
	let waiters = socketWaiters.get(socket);
	if (!waiters) {
		const all = new Set<() => void>();
		waiters = all;
		socketWaiters.set(socket, all);
		const closed = () => {
			socketWaiters.delete(socket);
			for (const waiter of all) waiter();
		};
		socket.once("close", closed);
	}
	waiters.add(over);
	const mine = waiters;
	return () => {
		mine.delete(over);
	};
}

/** Resolves once `outgoing` has gone out whole, or its connection is gone. */
function sent(outgoing: ServerResponse): Promise<void> {
	const { socket } = outgoing.req;
	if (outgoing.closed || socket.destroyed) return Promise.resolve();
	// A pipelined answer waits for the socket, and then has no `close` of its own.
	const queued = outgoing.socket === null;
	return new Promise((resolve) => {
		let stopWaiting = () => {};
		const over = () => {
			outgoing.off("close", over);
			stopWaiting();
			resolve();
		};
		outgoing.on("close", over);
		if (queued) stopWaiting = onSocketClose(socket, over);
	});
}

/**
 * The one gate in front of every route and file. What got in is counted until
 * its handler ends and, behind a server, until its answer has gone out whole:
 * `server.close()` destroys a connection whose answer ended but is not sent.
 */
export function takeWork(
	intake: Intake,
	ctx: Pick<Ctx, "hooks">,
): MiddlewareHandler {
	return async (c, next) => {
		if (intake.refusing()) return closingResponse(c, appNameOf(ctx));
		const { outgoing } = (c.env ?? {}) as { outgoing?: ServerResponse };
		if (outgoing) void intake.during(() => sent(outgoing));
		await intake.during(next);
	};
}
