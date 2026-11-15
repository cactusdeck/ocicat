import type { Context } from "hono";
import { readBytes } from "./body";
import { errorBody } from "./errors";

/** Uploads whose bodies may be in memory at once, for the whole process. */
const MAX_CONCURRENT_UPLOADS = 4;

export type UploadGate = {
	/** Reads an upload body, or answers 429 when too many are being read already. */
	read(
		c: Context,
		maxBytes: number,
		deadlineMs: number,
		beforeRead?: () => void,
	): Promise<Uint8Array | Response>;
};

/** One gate shared by attachments and logos: the memory cap is for the process, not per route. */
export function createUploadGate(): UploadGate {
	let reading = 0;
	return {
		async read(c, maxBytes, deadlineMs, beforeRead) {
			if (reading >= MAX_CONCURRENT_UPLOADS)
				return c.json(
					errorBody(
						"rate_limited",
						"Hay demasiadas subidas en curso. Inténtalo de nuevo en unos segundos.",
					),
					429,
					{ "Retry-After": "2" },
				);
			beforeRead?.();
			reading++;
			try {
				return await readBytes(c, maxBytes, deadlineMs);
			} finally {
				reading--;
			}
		},
	};
}
