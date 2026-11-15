import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import type { MiddlewareHandler } from "hono";
import type { Config } from "../config";

/** Paths that keep their own headers (JSON, MCP, sandboxed brand images). */
const OWN_POLICY = ["/api/", "/mcp", "/brand/"];
const startsWithAny = (path: string, prefixes: string[]): boolean =>
	prefixes.some(
		(p) =>
			path === p.replace(/\/$/, "") ||
			path.startsWith(p.endsWith("/") ? p : `${p}/`),
	);

/** The policy for pages and files of this installation (`PULSO_PUBLIC_URL`). */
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

/**
 * gzip for the web's static files, `/theme.css` and `pulso.json` only. The body is compressed
 * whole (they are small and already in memory); a streaming compressor stalled browsers that
 * load many assets at once.
 */
export const staticCompression: MiddlewareHandler = async (c, next) => {
	await next();
	const path = c.req.path;
	if (path !== "/.well-known/pulso.json" && startsWithAny(path, NEVER)) return;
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
	const packed = await gzip(body);
	headers.set("Content-Encoding", "gzip");
	headers.set("Content-Length", String(packed.length));
	const etag = headers.get("ETag");
	if (etag && !etag.startsWith("W/")) headers.set("ETag", `W/${etag}`);
	c.res = new Response(new Uint8Array(packed), { status: 200, headers });
};
