import { afterCommitIdle, type Ctx } from "@cactusdeck/pulso-core";
import type { ExtensionHost } from "./extensions/host";
import type { Intake } from "./intake";

export type ShutdownSteps = {
	ctx: Pick<Ctx, "db">;
	intake: Pick<Intake, "refuseNew" | "idle">;
	extensions: Pick<ExtensionHost, "drain" | "deactivate">;
	/** The background jobs, the webhook loop, the live sockets and the MCP sessions, in that order. */
	stopWork(): Promise<void>;
	/** Stops accepting requests and resolves once the server is closed. */
	closeServer(): Promise<void>;
	closeDatabase(): Promise<void>;
	/** Where a failed deactivation or stop goes; `console.error` by default. */
	error?: (err: unknown) => void;
};

/**
 * The server's way out, in order:
 * 1. at once, before any await, nothing new is taken and the 5 s of what is
 *    in flight in the module start;
 * 2. Pulso's own work stops, whatever was in flight ends (the server still
 *    answers 503 to whoever comes) and the server stops, all with the
 *    extension still plugged in: its policy and its hook decide until there is
 *    nothing left to decide;
 * 3. only then is the extension unplugged, the after-commit work still queued
 *    (listeners of transactions that already committed) runs to the end, and
 *    the database closes.
 * A failing deactivation or stop is reported and the rest still runs.
 */
export async function shutdownInOrder(steps: ShutdownSteps): Promise<void> {
	const error = steps.error ?? ((err: unknown) => console.error(err));
	steps.intake.refuseNew();
	steps.extensions.drain();
	await steps.stopWork().catch(error);
	// Still listening meanwhile: whoever comes is told 503, not left to guess.
	await steps.intake.idle();
	await steps.closeServer();
	await steps.extensions.deactivate().catch(error);
	await afterCommitIdle(steps.ctx);
	await steps.closeDatabase();
}
