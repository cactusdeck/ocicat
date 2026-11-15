import { createHash } from "node:crypto";
import type { Context } from "hono";

/** A short digest of a body, to make an ETag that follows its content. */
export const digest = (text: string): string =>
	createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Whether `If-None-Match` names this ETag (weak or strong) or is `*`. */
export function matches(c: Context, etag: string): boolean {
	const header = c.req.header("if-none-match");
	if (header === undefined) return false;
	return header
		.split(",")
		.map((v) => v.trim().replace(/^W\//, ""))
		.some((v) => v === "*" || v === etag);
}

/** 304 with the headers a cache needs to keep the entry fresh. */
export function notModified(
	c: Context,
	etag: string,
	cacheControl: string,
): Response {
	return c.body(null, 304, { ETag: etag, "Cache-Control": cacheControl });
}
