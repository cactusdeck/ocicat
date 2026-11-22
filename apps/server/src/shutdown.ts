import { afterCommitIdle, type Ctx } from "@cactusdeck/pulso-core";
import type { ExtensionHost } from "./extensions/host";

export type ShutdownSteps = {
	ctx: Pick<Ctx, "db">;
	extensions: Pick<ExtensionHost, "deactivate">;
	/** The background jobs, the webhook loop, the live sockets and the MCP sessions, in that order. */
	stopWork(): Promise<void>;
	/** Stops accepting requests and resolves once the server is closed. */
	closeServer(): Promise<void>;
	closeDatabase(): Promise<void>;
	/** Where a failed deactivation or stop goes; `console.error` by default. */
	error?: (err: unknown) => void;
};

/**
 * The server's way out, in order: the extension is unplugged first (its loops
 * stop, its listeners and steps go), then Pulso's own work and the server
 * stop, then the after-commit work still queued (listeners of transactions
 * that already committed) runs to the end, and only then the database closes.
 * A failing deactivation or stop is reported and the rest still runs.
 */
export async function shutdownInOrder(steps: ShutdownSteps): Promise<void> {
	const error = steps.error ?? ((err: unknown) => console.error(err));
	await steps.extensions.deactivate().catch(error);
	await steps.stopWork().catch(error);
	await steps.closeServer();
	await afterCommitIdle(steps.ctx);
	await steps.closeDatabase();
}
