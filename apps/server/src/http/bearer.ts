import { authenticateToken } from "@cactusdeck/pulso-core";
import {
	AGENT_SESSION_VALUE,
	PulsoError,
	parseToken,
	type Text,
	unauthenticated,
} from "@cactusdeck/pulso-shared";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { AppDeps, RouteDeps } from "./app";
import { clientIp } from "./clientIp";
import { errorIn } from "./errors";
import { type AppEnv, sessionCookieName } from "./session";

const API_PREFIX = "/api/v1";
/** `Ocicat-Session`: the caller's name for one run; kept short and plain so it is safe in the history. */
const SESSION_HEADER = "ocicat-session";

const BEARER = /^Bearer[ \t]+(\S+)[ \t]*$/i;

/** The raw token of an `Authorization: Bearer` header, or null (absent or another scheme). */
export function bearerOf(header: string | undefined): string | null {
	const m = header ? BEARER.exec(header) : null;
	return m ? (m[1] ?? null) : null;
}

export const ONE_AUTHORIZATION: Text = {
	es: "Envía una sola cabecera Authorization",
	en: "Send a single Authorization header",
};
export const SESSION_OR_TOKEN: Text = {
	es: "Usa la sesión del navegador o un token, no las dos cosas a la vez",
	en: "Use the browser session or a token, not both at once",
};

type Rule = [method: string, path: RegExp];
const seg = "[^/]+";
const rule = (method: string, path: string): Rule => [
	method,
	new RegExp(`^${path.replaceAll(".", "\\.").replaceAll(":", seg)}$`),
];

/**
 * The routes a token may reach (paths after `/api/v1`). Everything else is
 * account, setup, instance administration, workspace management, tokens and
 * agent management, project management (settings, archive, access lists, agent
 * instructions, statuses: core never gives those to a token) and sign-in: the
 * cookie session only.
 * Reaching a route here still goes through the services' own checks (scope,
 * project list, role), so being listed grants nothing by itself.
 */
const ALLOWED: Rule[] = [
	rule("GET", "/health"),
	rule("GET", "/realtime"),
	rule("GET", "/workspaces"),
	rule("GET", "/workspaces/:"),
	// Tokens read how the workspace looks; writing appearance is administering.
	rule("GET", "/workspaces/:/theme"),
	...["members", "teams", "labels", "projects", "views", "agent-sessions"].map(
		(p) => rule("GET", `/workspaces/:/${p}`),
	),
	rule("GET", "/workspaces/:/notifications"),
	rule("GET", "/workspaces/:/notifications/unread"),
	rule("POST", "/workspaces/:/notifications/read"),
	rule("GET", "/workspaces/:/projects/:"),
	rule("POST", "/workspaces/:/projects"),
	rule("POST", "/workspaces/:/labels"),
	rule("POST", "/workspaces/:/views"),
	rule("GET", "/workspaces/:/tasks/:"),
	rule("POST", "/workspaces/:/tasks/search"),
	rule("POST", "/workspaces/:/tasks/counts"),
	rule("POST", "/workspaces/:/agent-sessions/:/undo"),
	...["statuses", "tasks", "people", "fields", "dependencies"].map((p) =>
		rule("GET", `/projects/:/${p}`),
	),
	// Field definitions are managed with project.manage (no token holds it); only
	// reading them is open. Templates are written with project.write.
	rule("GET", "/fields/:/usage"),
	// The image behind a board is read with project.read; changing it is project.manage, which no token holds.
	rule("GET", "/projects/:/background"),
	rule("GET", "/projects/:/templates"),
	rule("POST", "/projects/:/templates"),
	rule("GET", "/templates/:"),
	rule("PATCH", "/templates/:"),
	rule("DELETE", "/templates/:"),
	rule("PATCH", "/labels/:"),
	rule("DELETE", "/labels/:"),
	rule("PATCH", "/views/:"),
	rule("DELETE", "/views/:"),
	rule("POST", "/tasks"),
	rule("GET", "/tasks/:"),
	rule("PATCH", "/tasks/:"),
	rule("DELETE", "/tasks/:"),
	rule("GET", "/tasks/:/activity"),
	...["move", "restore", "comments", "attachments", "relations"].map((p) =>
		rule("POST", `/tasks/:/${p}`),
	),
	rule("DELETE", "/relations/:"),
	rule("PATCH", "/comments/:"),
	rule("DELETE", "/comments/:"),
	rule("PUT", "/comments/:/reactions/:"),
	rule("DELETE", "/comments/:/reactions/:"),
	rule("GET", "/attachments/:/content"),
	rule("DELETE", "/attachments/:"),
	rule("POST", "/events/:/undo"),
	// Cycles and milestones are project.write / membership, never administering.
	rule("GET", "/projects/:/cycles"),
	rule("POST", "/projects/:/cycles"),
	rule("GET", "/cycles/:"),
	rule("PATCH", "/cycles/:"),
	rule("DELETE", "/cycles/:"),
	rule("POST", "/cycles/:/close"),
	rule("GET", "/workspaces/:/milestones"),
	rule("POST", "/workspaces/:/milestones"),
	rule("GET", "/milestones/:"),
	rule("PATCH", "/milestones/:"),
	rule("DELETE", "/milestones/:"),
];

/**
 * Whether a request made with a token may use this route. `path` is relative
 * to `/api/v1`. `extra` are the active extension's rules, which the host
 * already confined to `/ext/<id>/`.
 */
export function bearerAllowed(
	method: string,
	path: string,
	extra: ReadonlyArray<readonly [method: string, path: string]> = [],
): boolean {
	const m = method.toUpperCase();
	const matches = ([rm, re]: Rule) => rm === m && re.test(path);
	return ALLOWED.some(matches) || extra.some((r) => matches(rule(...r)));
}

/**
 * First gate of `/api/*`: notes the Bearer credential and refuses (400) a
 * request that carries both a session cookie and a Bearer token, before the
 * Origin check and before anything else looks at either.
 */
export function bearerGuard(publicUrl: string): MiddlewareHandler<AppEnv> {
	// The installation's session cookie only: elsewhere a plain one is nobody's.
	const cookieName = sessionCookieName(publicUrl);
	return async (c, next) => {
		const header = c.req.header("authorization");
		// Two Authorization headers arrive joined by a comma; no token has one.
		if (
			header !== undefined &&
			/^Bearer\b/i.test(header) &&
			header.includes(",")
		)
			return errorIn(c, 400, "validation", ONE_AUTHORIZATION);
		const raw = bearerOf(header);
		c.set("bearer", raw);
		if (raw !== null && getCookie(c, cookieName) !== undefined)
			return errorIn(c, 400, "validation", SESSION_OR_TOKEN);
		await next();
	};
}

function agentSessionOf(c: Context, raw: string): string | undefined {
	const value = c.req.header(SESSION_HEADER);
	if (value === undefined) return undefined;
	if (!AGENT_SESSION_VALUE.test(value))
		throw new PulsoError(
			"validation",
			{
				es: "Ocicat-Session debe tener 1 a 40 letras, números, punto, guion o guion bajo",
				en: "Ocicat-Session must be 1 to 40 letters, numbers, dot, hyphen or underscore",
			},
			{ field: "Ocicat-Session" },
		);
	// Namespaced by the token so two people choosing the same name never share a session.
	const prefix = parseToken(raw)?.prefix ?? "";
	return `${prefix}.${value}`;
}

/**
 * Turns the Bearer token into `c.var.actor`: invalid or revoked is 401; routes
 * outside the allow-list (Pulso's and the active extension's) are 403; 600
 * requests per minute per token (429).
 * Never logs or echoes the token.
 */
export async function authenticateBearer(
	{
		ctx,
		limits,
		config,
		extensions,
	}: Pick<RouteDeps, "ctx" | "limits" | "config" | "extensions">,
	c: Context<AppEnv>,
	raw: string,
): Promise<void> {
	const found = await authenticateToken(ctx, raw, ctx.now(), { via: "api" });
	if (found?.actor.kind !== "user" || !found.actor.token) {
		// Only Bearer requests get here: the cookie's 401s never count.
		limits.badBearer.hit(clientIp(c, config.trustProxy));
		throw unauthenticated();
	}
	limits.token.hit(found.actor.token.id);
	const path = c.req.path.startsWith(API_PREFIX)
		? c.req.path.slice(API_PREFIX.length)
		: c.req.path;
	if (!bearerAllowed(c.req.method, path, extensions?.bearerRules()))
		throw new PulsoError("forbidden", {
			es: "Esta acción solo se hace desde el navegador, con tu sesión",
			en: "This action is only done from the browser, with your session",
		});
	const agentSessionId = agentSessionOf(c, raw);
	c.set("actor", {
		...found.actor,
		...(agentSessionId ? { agentSessionId } : {}),
	});
	c.set("user", null);
	c.set("sessionToken", null);
}

export type { AppDeps };
