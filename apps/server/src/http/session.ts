import { type Actor, resolveSession } from "@cactusdeck/pulso-core";
import { PulsoError, type UserDTO } from "@cactusdeck/pulso-shared";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Config } from "../config";
import type { AppDeps } from "./app";

export const SESSION_COOKIE = "pulso_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Per-request data set by the session middleware. */
export type AppEnv = {
	Variables: {
		actor: Actor | null;
		user: UserDTO | null;
		sessionToken: string | null;
	};
};

/** Resolves the `pulso_session` cookie into `c.var.actor` (or `null`). */
export function sessionMiddleware({ ctx }: AppDeps): MiddlewareHandler<AppEnv> {
	return async (c, next) => {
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
	if (!actor) {
		throw new PulsoError("unauthenticated", "Inicia sesión para continuar");
	}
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
