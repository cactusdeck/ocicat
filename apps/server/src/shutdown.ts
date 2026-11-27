import type { Server } from "node:net";
import { afterCommitIdle, type Ctx } from "@cactusdeck/pulso-core";
import type { ExtensionHost } from "./extensions/host";
import { ANSWERS_MARGIN_MS, IN_FLIGHT_WAIT_MS, type Intake } from "./intake";

export type ShutdownSteps = {
	ctx: Pick<Ctx, "db">;
	intake: Pick<Intake, "refuseNew" | "idle">;
	extensions: Pick<ExtensionHost, "close" | "drain" | "deactivate">;
	/** The server's connections, cut once the drain and its margin are over. */
	connections?: Pick<Connections, "cut">;
	/**
	 * The background jobs, the webhook loop, the live sockets and the MCP
	 * sessions, in that order; what fails on the way goes to `error`.
	 */
	stopWork(error: (err: unknown) => void): Promise<void>;
	/** Stops accepting requests and resolves once the server is closed. */
	closeServer(): Promise<void>;
	closeDatabase(): Promise<void>;
	/** Where a failed deactivation or stop goes; `console.error` by default. */
	error?: (err: unknown) => void;
};

/**
 * The server's way out, in order:
 * 1. at once, before any await, nothing new is taken, no module is activated
 *    any more and the 5 s of what is in flight in the module start;
 * 2. Pulso's own work stops, whatever was in flight ends (the server still
 *    answers 503 to whoever comes) and the server stops, all with the
 *    extension still plugged in: its policy and its hook decide until there is
 *    nothing left to decide;
 * 3. only then is the extension unplugged (once its `mcp.run` calls and the
 *    after-commit work in flight ended, still with its policy), the
 *    after-commit work still queued runs to the end, and the database closes.
 * Past the drain and a margin for its last answers, whatever connection
 * remains is cut: a peer that does not read, or never ends its request, holds
 * no shutdown.
 * A failing deactivation or stop is reported and the rest still runs.
 */
export async function shutdownInOrder(steps: ShutdownSteps): Promise<void> {
	const error = steps.error ?? ((err: unknown) => console.error(err));
	steps.intake.refuseNew();
	// No module is activated from here on (an upload in flight is refused).
	steps.extensions.close();
	steps.extensions.drain();
	const { connections } = steps;
	const cutting = connections
		? setTimeout(() => connections.cut(), IN_FLIGHT_WAIT_MS + ANSWERS_MARGIN_MS)
		: undefined;
	try {
		await steps.stopWork(error).catch(error);
		// Still listening meanwhile: whoever comes is told 503, not left to guess.
		await steps.intake.idle();
		await steps.closeServer();
	} finally {
		clearTimeout(cutting);
	}
	await steps.extensions.deactivate().catch(error);
	await afterCommitIdle(steps.ctx);
	await steps.closeDatabase();
}

/** Something that stops, and resolves once it did. */
type Stoppable = { stop(): Promise<void> };

/**
 * The background work, stopped for a shutdown: the jobs at once, and in the
 * same tick the webhook loop, which then starts no pass (a delivery in flight
 * ends); once both are over, the live sockets say goodbye, then the MCP
 * sessions close. A stop that fails goes to `error` and the rest still stop.
 */
export function stopBackground(
	work: {
		jobs: Stoppable[];
		webhooks: Stoppable;
		realtime: Stoppable;
		mcp: Stoppable;
	},
	error: (err: unknown) => void,
): Promise<void> {
	const settled = (p: Promise<unknown>) => p.catch(error);
	return Promise.all([
		...work.jobs.map((job) => settled(job.stop())),
		settled(work.webhooks.stop()),
	])
		.then(() => settled(work.realtime.stop()))
		.then(() => work.mcp.stop());
}

export interface Connections {
	/** Destroys every open connection, and from now on each new one at once. */
	cut(): void;
}

/** Keeps the connections of `server` (upgraded ones too) so that a shutdown can cut them. */
export function trackConnections(server: Pick<Server, "on">): Connections {
	const open = new Set<{
		destroy(): void;
		once(e: "close", f: () => void): void;
	}>();
	let over = false;
	server.on("connection", (socket) => {
		if (over) return socket.destroy();
		open.add(socket);
		socket.once("close", () => open.delete(socket));
	});
	return {
		cut() {
			over = true;
			for (const socket of open) socket.destroy();
			open.clear();
		},
	};
}
