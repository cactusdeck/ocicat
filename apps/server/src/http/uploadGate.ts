import type { Context } from "hono";
import { readBytes, requestBody } from "./body";
import { errorIn } from "./errors";

/**
 * Uploads in flight at once, for the whole process. Attachments stream to
 * disk or S3 and only logos are read whole, but every upload still holds disk,
 * CPU and a connection.
 */
const MAX_CONCURRENT_UPLOADS = 4;

export type UploadGate = {
	/** Reads a small upload body whole (logos), or answers 429 when all slots are taken. */
	read(
		c: Context,
		maxBytes: number,
		deadlineMs: number,
		beforeRead?: () => void,
	): Promise<Uint8Array | Response>;
	/**
	 * Hands the request body as a stream (see `requestBody`) to `store`, holding
	 * a slot until `store` settles, or answers 429 when all slots are taken.
	 */
	stream<T>(
		c: Context,
		maxBytes: number,
		store: (body: ReadableStream<Uint8Array>) => Promise<T>,
		beforeRead?: () => void,
	): Promise<T | Response>;
};

/** One gate shared by attachments and logos: the cap is for the process, not per route. */
export function createUploadGate(): UploadGate {
	let running = 0;
	const busy = (c: Context) =>
		errorIn(
			c,
			429,
			"rate_limited",
			{
				es: "Hay demasiadas subidas en curso. Inténtalo de nuevo en unos segundos.",
				en: "Too many uploads in progress. Try again in a few seconds.",
			},
			undefined,
			{ "Retry-After": "2" },
		);
	return {
		async read(c, maxBytes, deadlineMs, beforeRead) {
			if (running >= MAX_CONCURRENT_UPLOADS) return busy(c);
			beforeRead?.();
			running++;
			try {
				return await readBytes(c, maxBytes, deadlineMs);
			} finally {
				running--;
			}
		},
		async stream(c, maxBytes, store, beforeRead) {
			if (running >= MAX_CONCURRENT_UPLOADS) return busy(c);
			beforeRead?.();
			running++;
			try {
				return await store(requestBody(c, maxBytes));
			} finally {
				running--;
			}
		},
	};
}
