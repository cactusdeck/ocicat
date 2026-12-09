import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Ctx } from "../ctx";
import { txStatements } from "./queryCount";

/** `OCICAT_PERF=1` (`pnpm check:perf:core`) turns on the strict timing budgets of perf tests. */
export const STRICT_PERF = process.env.OCICAT_PERF === "1";

let gc: (() => void) | null | undefined;

/**
 * Forces a garbage collection where the runtime allows it (V8's `gc`, exposed
 * at run time), so a figure measures what is held, not what waits to be
 * collected. Elsewhere it does nothing.
 */
export function collectGarbage(): void {
	if (gc === undefined) {
		try {
			setFlagsFromString("--expose-gc");
			gc = runInNewContext("gc") as () => void;
		} catch {
			gc = null;
		}
	}
	gc?.();
}

const MB = 1024 * 1024;

/** Memory around `run`, in MB: JS heap and resident set, before, at the peak and after. */
export interface MemoryFigures {
	heap: { before: number; peak: number; after: number };
	rss: { before: number; peak: number; after: number };
}

/**
 * Runs `run` (one transaction on `ctx`) and measures the process's memory:
 * before (after a collection), the peak (sampled at every statement of the
 * transaction, when everything the next statement sends is already built,
 * and every few milliseconds), and after (after a collection: what it left
 * behind).
 */
export async function memoryDuring(
	ctx: Ctx,
	run: () => Promise<unknown>,
): Promise<MemoryFigures> {
	collectGarbage();
	const start = process.memoryUsage();
	let heap = start.heapUsed;
	let rss = start.rss;
	const sample = () => {
		const now = process.memoryUsage();
		heap = Math.max(heap, now.heapUsed);
		rss = Math.max(rss, now.rss);
	};
	const timer = setInterval(sample, 5);
	try {
		await txStatements(ctx, run, sample);
		sample();
	} finally {
		clearInterval(timer);
	}
	collectGarbage();
	const end = process.memoryUsage();
	const mb = (n: number) => n / MB;
	return {
		heap: {
			before: mb(start.heapUsed),
			peak: mb(heap),
			after: mb(end.heapUsed),
		},
		rss: { before: mb(start.rss), peak: mb(rss), after: mb(end.rss) },
	};
}
