import {
	getBrandAsset,
	getInstanceAppearance,
	getInstanceTheme,
} from "@cactusdeck/pulso-core";
import { PulsoError, themeToCss } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "./app";
import { createBytesCache } from "./brandCache";
import { digest, matches, notModified } from "./conditional";
import type { AppEnv } from "./session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_CACHE = "no-cache";
/**
 * The brand images kept in memory (logos up to 512 KB, the sign-in image up to 2 MB): anyone may
 * ask for them without a session, so many readers at once share one copy instead of one each.
 */
export const BRAND_BYTES_CACHE = 8 * 1024 * 1024;

/**
 * Public, outside `/api`: the installation's theme as CSS and the logos.
 * A logo id is a random UUID nobody can guess, so workspace logos are served
 * here too (the mobile app and email need them without a cookie). Files are
 * images by their bytes and are sandboxed, so nothing in them can run.
 */
export function brandRoutes({ ctx, extensions }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const bytes = createBytesCache(BRAND_BYTES_CACHE);

	routes.get("/theme.css", async (c) => {
		const theme = await getInstanceTheme(ctx);
		const own = themeToCss(theme.colors);
		// After Pulso's, so that it wins; as a stylesheet, whatever it holds is only CSS.
		const added = (await extensions?.brandCss()) ?? "";
		const css = added === "" ? own : `${own}\n${added}`;
		const etag = `"t${theme.version}-${digest(css)}"`;
		if (matches(c, etag)) return notModified(c, etag, NO_CACHE);
		return c.body(css, 200, {
			"Content-Type": "text/css; charset=utf-8",
			"Cache-Control": NO_CACHE,
			ETag: etag,
		});
	});

	// Before `/brand/:id`: the name `favicon` is not an id.
	routes.get("/brand/favicon", async (c) => {
		const { faviconId } = await getInstanceAppearance(ctx);
		return c.body(null, 302, {
			Location: faviconId === null ? "/favicon.svg" : `/brand/${faviconId}`,
			"Cache-Control": NO_CACHE,
		});
	});

	routes.get("/brand/:id", async (c) => {
		const id = c.req.param("id");
		const asset = UUID.test(id)
			? await getBrandAsset(ctx, id, bytes.load)
			: null;
		if (!asset)
			throw new PulsoError("not_found", {
				es: "No encontramos esa imagen",
				en: "We could not find that image",
			});
		return c.body(asset.data as Uint8Array<ArrayBuffer>, 200, {
			"Content-Type": asset.contentType,
			"Content-Length": String(asset.data.byteLength),
			"Cache-Control": "public, max-age=31536000, immutable",
			"Content-Security-Policy": "sandbox; default-src 'none'",
			// Public by design: other origins (mobile app, email clients) embed them.
			"Cross-Origin-Resource-Policy": "cross-origin",
		});
	});

	return routes;
}
