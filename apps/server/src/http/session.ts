import { type Actor, resolveSession } from "@cactusdeck/pulso-core";
import { type UserDTO, unauthenticated } from "@cactusdeck/pulso-shared";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Config } from "../config";
import type { RouteDeps } from "./app";
import { authenticateBearer } from "./bearer";

/**
 * The session cookie over plain http (`PULSO_PUBLIC_URL` on localhost, for
 * development): browsers refuse a `__Host-` cookie that is not Secure.
 */
export const PLAIN_SESSION_COOKIE = "ocicat_session";
/**
 * The session cookie over https. The browser keeps a `__Host-` cookie only
 * when it is Secure, has `Path=/` and no `Domain`, so a sibling subdomain
 * cannot plant one (nor overwrite it) for this host.
 */
export const HOST_SESSION_COOKIE = "__Host-ocicat_session";
/** Every name the session cookie may have: neither ever reaches a module. */
export const SESSION_COOKIE_NAMES = [
	HOST_SESSION_COOKIE,
	PLAIN_SESSION_COOKIE,
] as const;

const isHttps = (publicUrl: string): boolean =>
	publicUrl.startsWith("https://");

/**
 * The one place that decides the session cookie's name: from the
 * installation's configured public URL, never from what a request says
 * (`Host`, `X-Forwarded-Proto`). On https only `__Host-ocicat_session` is a
 * session; an `ocicat_session` there is nobody's.
 */
export function sessionCookieName(publicUrl: string): string {
	return isHttps(publicUrl) ? HOST_SESSION_COOKIE : PLAIN_SESSION_COOKIE;
}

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
 * session cookie of `sessionCookieName(config.publicUrl)`.
 */
export function sessionMiddleware(
	deps: Pick<RouteDeps, "ctx" | "limits" | "config" | "extensions">,
): MiddlewareHandler<AppEnv> {
	const { ctx } = deps;
	const name = sessionCookieName(deps.config.publicUrl);
	return async (c, next) => {
		const bearer = c.get("bearer");
		if (bearer) {
			await authenticateBearer(deps, c, bearer);
			await next();
			return;
		}
		const token = getCookie(c, name) ?? null;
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

/** Host-only (no `Domain`), `Path=/`, and Secure on https: what `__Host-` asks. */
function cookieOptions(config: Config) {
	return {
		httpOnly: true,
		sameSite: "Lax" as const,
		path: "/",
		secure: isHttps(config.publicUrl),
	};
}

/** Sets the session cookie (replacing the one there was). */
export function setSessionCookie(
	c: Context,
	config: Config,
	token: string,
): void {
	setCookie(c, sessionCookieName(config.publicUrl), token, {
		...cookieOptions(config),
		maxAge: SESSION_MAX_AGE_SECONDS,
	});
}

/**
 * Expires the session cookie. On https also a plain `ocicat_session` this host
 * may have left (from before, or from http): it is no session there, but it
 * should not linger. One a sibling planted with its own `Domain` stays (no
 * response from this host can name that cookie); it is ignored all the same.
 */
export function clearSessionCookie(c: Context, config: Config): void {
	const expired = { ...cookieOptions(config), maxAge: 0, expires: new Date(0) };
	const name = sessionCookieName(config.publicUrl);
	setCookie(c, name, "", expired);
	if (name !== PLAIN_SESSION_COOKIE)
		setCookie(c, PLAIN_SESSION_COOKIE, "", expired);
}
