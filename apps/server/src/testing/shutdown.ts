import { shutdownInOrder } from "../shutdown";
import type { TestApp } from "./client";

type Closable = {
	close(done: () => void): unknown;
	closeIdleConnections?: () => void;
	closeAllConnections?: () => void;
};

/** `promise`, or "late" after `ms`: a red test fails instead of hanging. */
export async function within<T>(
	promise: Promise<T>,
	ms: number,
): Promise<T | "late"> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<"late">((resolve) => {
		timer = setTimeout(() => resolve("late"), ms);
	});
	try {
		return await Promise.race([promise, late]);
	} finally {
		clearTimeout(timer);
	}
}

export function deferred<T = void>() {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts the shutdown of `main.ts` over a test app and its HTTP server (none:
 * every client is gone already). `finished` is false when it took over `ms`;
 * the sockets are then cut so that the test still ends.
 */
export function startShutdown(t: TestApp, server?: Closable) {
	const order: string[] = [];
	const done = shutdownInOrder({
		ctx: t.ctx,
		intake: t.intake,
		extensions: t.extensions,
		stopWork: () => t.mcp.stop(),
		closeServer: () =>
			new Promise<void>((resolve) => {
				if (!server) return resolve();
				server.close(() => resolve());
				server.closeIdleConnections?.();
			}),
		closeDatabase: async () => void order.push("database"),
	});
	return {
		order,
		async finished(ms = 9_000): Promise<boolean> {
			const result = await within(done, ms);
			if (result !== "late") return true;
			server?.closeAllConnections?.();
			await within(done, 1_000);
			return false;
		},
	};
}
