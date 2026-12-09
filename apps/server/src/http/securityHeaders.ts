import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import type { MiddlewareHandler } from "hono";
import type { Config } from "../config";
import type { GzipKey } from "./static";

/** Paths that keep their own headers (JSON, MCP, sandboxed brand images). */
const OWN_POLICY = ["/api/", "/mcp", "/brand/"];
const startsWithAny = (path: string, prefixes: string[]): boolean =>
	prefixes.some(
		(p) =>
			path === p.replace(/\/$/, "") ||
			path.startsWith(p.endsWith("/") ? p : `${p}/`),
	);

/** The policy for pages and files of this installation (`OCICAT_PUBLIC_URL`). */
export function contentSecurityPolicy(publicUrl: string): string {
	const url = new URL(publicUrl);
	// The socket's scheme follows the page's: https (even on localhost, behind Caddy) is wss.
	const socket = `${url.protocol === "https:" ? "wss" : "ws"}://${url.host}`;
	return [
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		// The two avatar hosts the app already shows (OAuth sign-in stores their URLs).
		"img-src 'self' blob: data: https://avatars.githubusercontent.com https://*.googleusercontent.com",
		"font-src 'self'",
		`connect-src 'self' ${socket}`,
		"object-src 'none'",
		"base-uri 'none'",
		"frame-ancestors 'none'",
		"form-action 'self'",
		"manifest-src 'self'",
	].join("; ");
}

/** Baseline headers on every response, plus the CSP outside `/api`, `/mcp` and `/brand/`. */
export function securityHeaders(config: Config): MiddlewareHandler {
	const policy = contentSecurityPolicy(config.publicUrl);
	return async (c, next) => {
		await next();
		c.header("X-Content-Type-Options", "nosniff");
		// The public board's page and API say `no-referrer` themselves (their address is a credential).
		if (!c.res.headers.has("Referrer-Policy"))
			c.header("Referrer-Policy", "same-origin");
		c.header("X-Frame-Options", "DENY");
		if (!startsWithAny(c.req.path, OWN_POLICY))
			c.header("Content-Security-Policy", policy);
	};
}

// Never compressed: the API (cookies and secrets next to attacker-chosen text, BREACH), MCP
// streams, brand images, the OAuth endpoints and the other well-known documents.
const NEVER = ["/api/", "/mcp", "/brand/", "/oauth/", "/.well-known/"];
const gzip = promisify(gzipCallback);
const MIN_BYTES = 1024;
const COMPRESSIBLE =
	/^(text\/|application\/(javascript|json|manifest\+json)|image\/svg\+xml)/;

/** Files the compressor remembers (one per file of the web package, plus `index.html`). */
const GZIP_SLOTS = 512;

/**
 * gzip for the web's static files, `/theme.css` and `ocicat.json` only. The body is compressed
 * whole (they are small and already in memory); a streaming compressor stalled browsers that
 * load many assets at once. A file served untransformed (it says so with `gzipKey`: its path and
 * its modification time) is compressed once and remembered until it changes; `index.html` is
 * keyed by what its rewrite depends on (theme version and name). Everything else is compressed
 * each time.
 */
export function createStaticCompression(
	pack: (body: Buffer) => Promise<Buffer> = gzip,
): MiddlewareHandler {
	const remembered = new Map<string, { stamp: string; packed: Buffer }>();
	return async (c, next) => {
		await next();
		const path = c.req.path;
		if (path !== "/.well-known/ocicat.json" && startsWithAny(path, NEVER))
			return;
		const res = c.res;
		if (c.req.method !== "GET" || res.status !== 200 || !res.body) return;
		if (res.headers.has("Content-Encoding")) return;
		if (!/\bgzip\b/.test(c.req.header("Accept-Encoding") ?? "")) return;
		if (!COMPRESSIBLE.test(res.headers.get("Content-Type") ?? "")) return;
		const body = Buffer.from(await res.arrayBuffer());
		const headers = new Headers(res.headers);
		headers.append("Vary", "Accept-Encoding");
		if (body.length < MIN_BYTES) {
			c.res = new Response(new Uint8Array(body), { status: 200, headers });
			return;
		}
		const key = c.get("gzipKey") as GzipKey | undefined;
		let packed = key ? remembered.get(key.slot) : undefined;
		if (!packed || !key || packed.stamp !== key.stamp) {
			const fresh = await pack(body);
			packed = { stamp: key?.stamp ?? "", packed: fresh };
			if (key) {
				remembered.delete(key.slot);
				remembered.set(key.slot, packed);
				if (remembered.size > GZIP_SLOTS) {
					const oldest = remembered.keys().next();
					if (!oldest.done) remembered.delete(oldest.value);
				}
			}
		}
		headers.set("Content-Encoding", "gzip");
		headers.set("Content-Length", String(packed.packed.length));
		const etag = headers.get("ETag");
		if (etag && !etag.startsWith("W/")) headers.set("ETag", `W/${etag}`);
		c.res = new Response(new Uint8Array(packed.packed), {
			status: 200,
			headers,
		});
	};
}

export const staticCompression: MiddlewareHandler = createStaticCompression();
