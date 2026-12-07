import { type Actor, resolveSession } from "@cactusdeck/pulso-core";
import { type UserDTO, unauthenticated } from "@cactusdeck/pulso-shared";
import type { Context, MiddlewareHandler } from "hono";
import { setCookie } from "hono/cookie";
import type { Config } from "../config";
import type { RouteDeps } from "./app";
import { authenticateBearer } from "./bearer";

export const SESSION_COOKIE = "pulso_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** The most `pulso_session` values of one request that are looked up. */
const SESSION_TRIES = 4;

/**
 * The request's `pulso_session` values, in the order sent, without repeats,
 * read as Hono reads one (quotes taken off, `%` decoded). A browser sends
 * two when another site of the same domain (a sibling subdomain) planted
 * one: with a longer path it comes before the browser's own.
 */
function sessionTokens(c: Context): string[] {
	const out: string[] = [];
	for (const pair of (c.req.header("cookie") ?? "").split(";")) {
		const eq = pair.indexOf("=");
		if (eq < 0 || pair.slice(0, eq).trim() !== SESSION_COOKIE) continue;
		let value = pair.slice(eq + 1).trim();
		if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
			value = value.slice(1, -1);
		if (value.includes("%"))
			try {
				value = decodeURIComponent(value);
			} catch {
				// Kept as it came, as Hono keeps it.
			}
		if (value !== "" && !out.includes(value)) out.push(value);
	}
	return out;
}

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
 * first `pulso_session` cookie that is a live session (of the first
 * `SESSION_TRIES`): one planted ahead of the browser's own hides nothing.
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
		let token: string | null = null;
		let resolved: Awaited<ReturnType<typeof resolveSession>> = null;
		for (const sent of sessionTokens(c).slice(0, SESSION_TRIES)) {
			resolved = await resolveSession(ctx, sent);
			if (resolved) {
				token = sent;
				break;
			}
		}
		c.set("actor", resolved?.actor ?? null);
		c.set("user", resolved?.user ?? null);
		c.set("sessionToken", token);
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
