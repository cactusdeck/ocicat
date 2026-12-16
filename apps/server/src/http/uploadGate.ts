import type { Actor } from "@ocicat/core";
import type { Context } from "hono";
import { readBytes, requestBody } from "./body";
import { errorIn } from "./errors";

/**
 * Uploads in flight at once, for the whole process. Attachments stream to
 * disk or S3 and only logos are read whole, but every upload still holds disk,
 * CPU and a connection.
 */
const MAX_CONCURRENT_UPLOADS = 4;
/** Slots one person may hold at once. */
const MAX_UPLOADS_PER_USER = 2;
/** Slots one workspace may hold at once: the other workspaces always keep one. */
const MAX_UPLOADS_PER_WORKSPACE = 3;

/** The person behind `actor`, for `UploadOwner.userId`. */
export const uploaderOf = (actor: Actor): string | undefined =>
	actor.kind === "user" ? actor.userId : undefined;

/** Whose upload it is: each holds only its share of the slots. */
export type UploadOwner = {
	userId?: string | undefined;
	/** The workspace it goes to; `null` for the installation's own (logos, module). */
	workspaceId?: string | null | undefined;
};

export type UploadGate = {
	/** Reads a small upload body whole (logos), or answers 429 when no slot is free for `owner`. */
	read(
		c: Context,
		owner: UploadOwner,
		maxBytes: number,
		deadlineMs: number,
		beforeRead?: () => void,
	): Promise<Uint8Array | Response>;
	/**
	 * Hands the request body as a stream (see `requestBody`) to `store`, holding
	 * a slot until `store` settles, or answers 429 when no slot is free for `owner`.
	 */
	stream<T>(
		c: Context,
		owner: UploadOwner,
		maxBytes: number,
		store: (body: ReadableStream<Uint8Array>) => Promise<T>,
		beforeRead?: () => void,
	): Promise<T | Response>;
};

/**
 * One gate shared by attachments and logos: the cap is for the process, not per
 * route, and a person or a workspace takes only its share of it.
 */
export function createUploadGate(): UploadGate {
	let running = 0;
	const held = new Map<string, number>();
	const shares = (owner: UploadOwner): [string, number][] => [
		...(owner.userId
			? [[`user:${owner.userId}`, MAX_UPLOADS_PER_USER] as [string, number]]
			: []),
		...(owner.workspaceId
			? [
					[`ws:${owner.workspaceId}`, MAX_UPLOADS_PER_WORKSPACE] as [
						string,
						number,
					],
				]
			: []),
	];
	const free = (owner: UploadOwner) =>
		running < MAX_CONCURRENT_UPLOADS &&
		shares(owner).every(([key, max]) => (held.get(key) ?? 0) < max);
	const take = (owner: UploadOwner) => {
		running++;
		for (const [key] of shares(owner)) held.set(key, (held.get(key) ?? 0) + 1);
	};
	const give = (owner: UploadOwner) => {
		running--;
		for (const [key] of shares(owner)) {
			const n = (held.get(key) ?? 1) - 1;
			if (n > 0) held.set(key, n);
			else held.delete(key);
		}
	};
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
		async read(c, owner, maxBytes, deadlineMs, beforeRead) {
			if (!free(owner)) return busy(c);
			beforeRead?.();
			take(owner);
			try {
				return await readBytes(c, maxBytes, deadlineMs);
			} finally {
				give(owner);
			}
		},
		async stream(c, owner, maxBytes, store, beforeRead) {
			if (!free(owner)) return busy(c);
			beforeRead?.();
			take(owner);
			try {
				return await store(requestBody(c, maxBytes));
			} finally {
				give(owner);
			}
		},
	};
}
