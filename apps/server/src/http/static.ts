import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { type Ctx, getInstanceTheme } from "@ocicat/core";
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
	"/ext/",
	"/theme.css",
	"/oauth/authorize",
	"/oauth/token",
	"/oauth/register",
	"/oauth/revoke",
];
const isReserved = (path: string): boolean =>
	RESERVED.some((p) => path === p.replace(/\/$/, "") || path.startsWith(p));

/**
 * What every response about a public board carries, its page here and its
 * API: its address holds the link's token, so it is not indexed, not kept by
 * any cache and never sent on as a referrer.
 */
export const PUBLIC_BOARD_HEADERS = {
	"X-Robots-Tag": "noindex, nofollow",
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
} as const;

/** The public board's page: `/public/<token>`. */
const isPublicBoardPage = (path: string): boolean =>
	path.startsWith("/public/");

/** A file's bytes and what identifies this version of them (modification time and size). */
type FileRead = { body: Buffer; stamp: string };

async function readIfFile(path: string): Promise<FileRead | null> {
	try {
		const info = await stat(path);
		if (!info.isFile()) return null;
		return {
			body: await readFile(path),
			stamp: `${info.mtimeMs}|${info.size}`,
		};
	} catch {
		return null;
	}
}

/** What the compressor may remember about a response: one slot per file, valid while `stamp` is the same. */
export type GzipKey = { slot: string; stamp: string };

function send(
	c: Context,
	body: Buffer,
	file: string,
	cache: string,
	gzipKey?: GzipKey,
): Response {
	if (gzipKey) c.set("gzipKey", gzipKey);
	return c.body(new Uint8Array(body), 200, {
		"Content-Type":
			TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
		"Cache-Control": cache,
	});
}

const escapeHtml = (text: string): string =>
	text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

/**
 * `index.html` as this installation shows it: its name in `<title>` and in
 * `<meta name="ocicat-name">` (the web reads it for its first paint), the
 * favicon's address with the theme version, so a new icon is fetched at once,
 * and the installation's loading animation (an `<img data-boot-custom>` before
 * the CSS mark, which the page's boot styles then hide) when it has one.
 * Text only, never a script: the policy stays `script-src 'self'`.
 */
export function brandIndex(
	html: string,
	theme: { name: string; version: number; loadingAnimation: string | null },
): string {
	const name = escapeHtml(theme.name);
	let out = html
		.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${name}</title>`)
		.replace(
			/(<link\b[^>]*\bhref=")\/brand\/favicon(")/i,
			(_m, a: string, b: string) => `${a}/brand/favicon?v=${theme.version}${b}`,
		);
	const meta = `<meta name="ocicat-name" content="${name}" />`;
	out = /<meta\s+name="ocicat-name"[^>]*>/i.test(out)
		? out.replace(/<meta\s+name="ocicat-name"[^>]*>/i, () => meta)
		: out.replace(/<\/head>/i, () => `${meta}</head>`);
	if (theme.loadingAnimation !== null) {
		const src = escapeHtml(`${theme.loadingAnimation}?v=${theme.version}`);
		out = out.replace(
			/<svg data-boot-mark\b/,
			(mark) =>
				`<img data-boot-custom src="${src}" alt="" width="64" height="64">${mark}`,
		);
	}
	return out;
}

/** Serves `webDir`, with SPA fallback to `index.html` for non-reserved paths. */
export function staticFiles(
	webDir: string,
	ctx: Pick<Ctx, "db" | "log">,
): MiddlewareHandler {
	const root = resolve(webDir);

	async function sendIndex(c: Context, file: string): Promise<Response | null> {
		const read = await readIfFile(file);
		if (!read) return null;
		const theme = await getInstanceTheme(ctx);
		const html = brandIndex(read.body.toString("utf8"), theme);
		// This one is rewritten, so it is remembered by what the rewrite depends on.
		return send(c, Buffer.from(html, "utf8"), file, "no-cache", {
			slot: "index.html",
			stamp: `${read.stamp}|${theme.version}|${theme.name}`,
		});
	}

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
			if (target === join(root, "index.html")) {
				const page = await sendIndex(c, target);
				if (page) return page;
			}
			const read = await readIfFile(target);
			if (read) {
				const hashed = path.startsWith("/assets/");
				return send(
					c,
					read.body,
					target,
					hashed ? "public, max-age=31536000, immutable" : "no-cache",
					{ slot: target, stamp: read.stamp },
				);
			}
		}
		// A missing hashed asset is an error, not a page.
		if (path.startsWith("/assets/")) return next();

		const page = await sendIndex(c, join(root, "index.html"));
		if (!page) return next();
		if (isPublicBoardPage(path))
			for (const [name, value] of Object.entries(PUBLIC_BOARD_HEADERS))
				page.headers.set(name, value);
		return page;
	};
}
