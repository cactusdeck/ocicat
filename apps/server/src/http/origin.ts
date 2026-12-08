import { PulsoError } from "@cactusdeck/pulso-shared";
import type { MiddlewareHandler } from "hono";
import type { Config } from "../config";
import type { AppEnv } from "./session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/**
 * The one-click unsubscribe (RFC 8058): a mail provider posts it from its own
 * servers. It needs no session and does the same whoever sends it (the token
 * is the whole authority), so there is nothing to forge.
 */
const ONE_CLICK_UNSUBSCRIBE = /^\/api\/v1\/unsubscribe\/[^/]+$/;

/**
 * CSRF defence: every state-changing request must come from the public URL.
 * A request with no `Origin` is accepted only when it carries no cookie
 * (curl, scripts); a browser always sends `Origin` on unsafe methods. A request
 * with a Bearer token skips it: it carries no session cookie (the guard refused
 * the mix; any other cookie is no credential), so there is nothing to forge.
 * So does the one-click unsubscribe, whose effect does not depend on a session.
 * An extension's `publicPosts` never get here (`publicPosts.ts`).
 */
export function originCheck(config: Config): MiddlewareHandler<AppEnv> {
	return async (c, next) => {
		// A Bearer request has no session cookie (the guard refused the mix): nothing to forge.
		if (c.get("bearer")) return next();
		if (c.req.method === "POST" && ONE_CLICK_UNSUBSCRIBE.test(c.req.path))
			return next();
		if (!SAFE_METHODS.has(c.req.method)) {
			const origin = c.req.header("origin");
			const allowed =
				origin === undefined
					? c.req.header("cookie") === undefined
					: origin === config.publicUrl;
			if (!allowed)
				throw new PulsoError("forbidden", {
					es: "Origen no permitido",
					en: "Origin not allowed",
				});
		}
		await next();
	};
}
