import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { Context, MiddlewareHandler } from "hono";

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".txt": "text/plain; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".map": "application/json",
};

// Paths the web app must never shadow.
const RESERVED = [
	"/api/",
	"/mcp",
	"/.well-known/",
	"/brand/",
	"/theme.css",
	"/oauth/authorize",
	"/oauth/token",
	"/oauth/register",
	"/oauth/revoke",
];
const isReserved = (path: string): boolean =>
	RESERVED.some((p) => path === p.replace(/\/$/, "") || path.startsWith(p));

async function readIfFile(path: string): Promise<Buffer | null> {
	try {
		if (!(await stat(path)).isFile()) return null;
		return await readFile(path);
	} catch {
		return null;
	}
}

function send(c: Context, body: Buffer, file: string, cache: string): Response {
	return c.body(new Uint8Array(body), 200, {
		"Content-Type":
			TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
		"Cache-Control": cache,
	});
}

/** Serves `webDir`, with SPA fallback to `index.html` for non-reserved paths. */
export function staticFiles(webDir: string): MiddlewareHandler {
	const root = resolve(webDir);
	return async (c, next) => {
		const path = c.req.path;
		if (isReserved(path)) return next();

		let relative: string;
		try {
			relative = decodeURIComponent(path);
		} catch {
			return next();
		}
		if (relative.includes("\0")) return next();

		const target = resolve(join(root, relative));
		const inside = target === root || target.startsWith(root + sep);
		if (inside && target !== root) {
			const body = await readIfFile(target);
			if (body) {
				const hashed = path.startsWith("/assets/");
				return send(
					c,
					body,
					target,
					hashed ? "public, max-age=31536000, immutable" : "no-cache",
				);
			}
		}
		// A missing hashed asset is an error, not a page.
		if (path.startsWith("/assets/")) return next();

		const index = join(root, "index.html");
		const body = await readIfFile(index);
		return body ? send(c, body, index, "no-cache") : next();
	};
}
