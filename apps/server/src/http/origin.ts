import { PulsoError } from "@cactusdeck/pulso-shared";
import type { MiddlewareHandler } from "hono";
import type { Config } from "../config";
import type { AppEnv } from "./session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence: every state-changing request must come from the public URL.
 * A request with no `Origin` is accepted only when it carries no cookie
 * (curl, scripts); a browser always sends `Origin` on unsafe methods. A request
 * with a Bearer token skips it: it carries no cookie, so there is nothing to forge.
 */
export function originCheck(config: Config): MiddlewareHandler<AppEnv> {
	return async (c, next) => {
		// A Bearer request has no cookie (the guard refused the mix): nothing to forge.
		if (c.get("bearer")) return next();
		if (!SAFE_METHODS.has(c.req.method)) {
			const origin = c.req.header("origin");
			const allowed =
				origin === undefined
					? c.req.header("cookie") === undefined
					: origin === config.publicUrl;
			if (!allowed) throw new PulsoError("forbidden", "Origen no permitido");
		}
		await next();
	};
}
