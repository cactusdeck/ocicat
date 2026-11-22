import { type Actor, resolveSession } from "@cactusdeck/pulso-core";
import { type UserDTO, unauthenticated } from "@cactusdeck/pulso-shared";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Config } from "../config";
import type { RouteDeps } from "./app";
import { authenticateBearer } from "./bearer";

export const SESSION_COOKIE = "pulso_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Per-request data set by the session middleware. */
export type AppEnv = {
	Variables: {
		actor: Actor | null;
		user: UserDTO | null;
		sessionToken: string | null;
		/** The raw `Authorization: Bearer` token, when the request carries one. */
		bearer: string | null;
		/** Set by `markPublicPost`: a declared `publicPosts` path, so nobody is calling. */
		publicPost?: boolean;
	};
};

/**
 * Resolves who is calling into `c.var.actor` (or `null`): the Bearer token
 * when there is one (`bearerGuard` already refused cookie + Bearer), else the
 * `pulso_session` cookie.
 */
export function sessionMiddleware(
	deps: Pick<RouteDeps, "ctx" | "limits" | "config" | "extensions">,
): MiddlewareHandler<AppEnv> {
	const { ctx } = deps;
	return async (c, next) => {
		const bearer = c.get("bearer");
		if (bearer) {
			await authenticateBearer(deps, c, bearer);
			await next();
			return;
		}
		const token = getCookie(c, SESSION_COOKIE) ?? null;
		const resolved = token ? await resolveSession(ctx, token) : null;
		c.set("actor", resolved?.actor ?? null);
		c.set("user", resolved?.user ?? null);
		c.set("sessionToken", resolved ? token : null);
		await next();
	};
}

/** The signed-in actor, or a 401 `unauthenticated` error. */
export function requireActor(actor: Actor | null): Actor {
	if (!actor) throw unauthenticated();
	return actor;
}

function cookieOptions(config: Config) {
	return {
		httpOnly: true,
		sameSite: "Lax" as const,
		path: "/",
		secure: config.publicUrl.startsWith("https://"),
	};
}

export function setSessionCookie(
	c: Context,
	config: Config,
	token: string,
): void {
	setCookie(c, SESSION_COOKIE, token, {
		...cookieOptions(config),
		maxAge: SESSION_MAX_AGE_SECONDS,
	});
}

export function clearSessionCookie(c: Context, config: Config): void {
	setCookie(c, SESSION_COOKIE, "", {
		...cookieOptions(config),
		maxAge: 0,
		expires: new Date(0),
	});
}
