import { assertCan, resolveSession } from "@cactusdeck/pulso-core";
import { textIn } from "@cactusdeck/pulso-shared";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { getPath } from "hono/utils/url";
import { untilAbandoned, wasAbandoned } from "../../extensions/abandon";
import { isPlainPath, webBase } from "../../extensions/published";
import type {
	ExtEnv,
	ExtensionStatus,
	ExtRoutes,
} from "../../extensions/types";
import type { RouteDeps } from "../app";
import { capBody, tooLarge } from "../body";
import { clientIp } from "../clientIp";
import { errorIn, handleError, languageOf, notFound } from "../errors";
import {
	carriesBearer,
	forwardedHeaders,
	moduleError,
	untilSent,
} from "../moduleTraffic";
import { type AppEnv, requireActor, sessionCookieName } from "../session";

const API = "/api/v1";
const API_EXT = `${API}/ext`;
/** The most a request hands to a module. */
const EXT_BODY_LIMIT_BYTES = 10 * 1024 * 1024;
/** What a `Request` can carry to the module (no TRACE or CONNECT). */
const METHODS = new Set([
	"GET",
	"HEAD",
	"POST",
	"PUT",
	"PATCH",
	"DELETE",
	"OPTIONS",
]);
/** The browser keeps it for good; a shared cache never does. */
const CHUNK_CACHE = "private, max-age=31536000, immutable";

/** The module had not answered when the host gave up on it. */
function unanswered(c: Context): Response {
	c.header("Cache-Control", "no-store");
	return errorIn(c, 503, "unavailable", {
		es: "La extensión se desactivó antes de responder",
		en: "The extension was turned off before it answered",
	});
}

/**
 * The module's app inside one of Pulso's, so that what it throws and what it
 * lacks answer like the rest of the API. Its own `onError` still wins.
 */
function mount(routes: ExtRoutes): Hono<ExtEnv> {
	return new Hono<ExtEnv>()
		.route("/", routes as Hono<ExtEnv>)
		.onError(handleError)
		.notFound(notFound);
}

/**
 * The URL as the module sees it, its path cut after `/api/v1/ext/<id>`;
 * `null` when it is not this extension's, or when the cut path would read
 * differently from the one the token rules were checked on.
 */
function moduleUrl(c: Context<AppEnv>, id: string): string | null {
	const prefix = `${API_EXT}/${id}`;
	if (!METHODS.has(c.req.method) || !c.req.path.startsWith(`${prefix}/`))
		return null;
	const url = new URL(c.req.url);
	// The comparison below refuses what this cut gets wrong (an encoded prefix, dot segments).
	url.pathname = url.pathname.slice(prefix.length);
	const read = getPath(new Request(url.href));
	return read === c.req.path.slice(prefix.length) ? url.href : null;
}

/**
 * The active extension's state, for the installation's administrators, and
 * the fixed dispatcher to its routes. Mounted after Pulso's own `/api/v1`
 * routes: a request here already passed the Bearer rules, the Origin check
 * and the session, or is one of the extension's `publicPosts` and nobody's.
 */
export function extensionRoutes({
	ctx,
	config,
	extensions,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const mounted = new WeakMap<ExtRoutes, Hono<ExtEnv>>();

	routes.get("/admin/extension", async (c) => {
		await assertCan(ctx, requireActor(c.var.actor), "instance.manage", {
			type: "instance",
		});
		const status: ExtensionStatus = extensions?.status() ?? { state: "none" };
		if (status.state !== "failed" && status.state !== "incompatible")
			return c.json(status);
		// One language on the wire: the request's.
		const { text, ...said } = status;
		return c.json({ ...said, message: textIn(text, languageOf(c)) });
	});

	// `/ext/:id` without a slash matches too, and is the same 404.
	routes.all("/ext/:id/*", async (c) => {
		const call = extensions?.enter();
		if (!call) return notFound(c);
		let exceeded = () => false;
		try {
			const own = call.parts.routes;
			const url = own ? moduleUrl(c, call.ext.id) : null;
			const publicPost = c.get("publicPost") === true;
			// A public path reaches the module as nobody or not at all: not by
			// another spelling, nor declared by another activation.
			const declared =
				c.req.method === "POST" &&
				call.publicPosts.includes(c.req.path.slice(API.length));
			if (!own || !url || declared !== publicPost) {
				call.leave();
				return notFound(c);
			}
			const sent = c.req.raw;
			const capped = capBody(sent, EXT_BODY_LIMIT_BYTES);
			exceeded = capped.exceeded;
			const request = new Request(url, {
				method: c.req.method,
				headers: forwardedHeaders(sent.headers, publicPost),
				body: capped.body,
				signal: sent.signal,
				duplex: "half",
			} as RequestInit);
			const actor = publicPost ? null : c.var.actor;
			call.forwarded(request, {
				actor,
				withToken: c.var.bearer !== null || carriesBearer(sent.headers),
			});
			let app = mounted.get(own);
			if (!app) {
				app = mount(own);
				mounted.set(own, app);
			}
			const env = {
				// A copy: what the module does to it changes nobody's identity.
				actor: structuredClone(actor),
				clientIp: clientIp(c, config.trustProxy),
			};
			const handler = app;
			const res = await untilAbandoned(
				call,
				// `host.auth.signIn` only takes a Request from inside its own call.
				() => call.running(() => handler.fetch(request, env)),
				// Nobody waits for it any more: its body ends there.
				(late) => late.body?.cancel(),
			);
			if (exceeded()) {
				res.body?.cancel().catch(() => {});
				throw tooLarge();
			}
			return untilSent(res, call);
		} catch (thrown) {
			call.leave();
			if (wasAbandoned(thrown)) return unanswered(c);
			// Whatever the module made of a body that was cut.
			throw exceeded() ? tooLarge() : moduleError(call.ext.id, thrown);
		}
	});

	return routes;
}

/** A media type a header can carry: printable ASCII on one line. */
const MEDIA_TYPE = /^[\x21-\x7e][\x20-\x7e]{0,199}$/;

/**
 * What `web.asset` answered, copied and fit to serve: bytes and a media type.
 * `null` for anything else. Reading it may throw (the caller's catch).
 */
function servedAsset(
	file: unknown,
): { body: Uint8Array<ArrayBuffer>; type: string } | null {
	if (typeof file !== "object" || file === null) return null;
	const { body, type } = file as { body?: unknown; type?: unknown };
	if (!(body instanceof Uint8Array)) return null;
	if (typeof type !== "string" || !MEDIA_TYPE.test(type)) return null;
	return { body: new Uint8Array(body), type };
}

/**
 * The extension's web chunk, `/ext/<id>/<hash>/<path>`. Outside `/api`, so it
 * reads the cookie itself: without a live session (or with any
 * `Authorization`) there is nothing here.
 */
export function extensionAssetRoutes({
	ctx,
	config,
	extensions,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const cookieName = sessionCookieName(config.publicUrl);

	const missing = (c: Context) => {
		// Never let a cache keep the 404 of a signed-out visitor at the chunk's address.
		c.header("Cache-Control", "no-store");
		return notFound(c);
	};

	routes.get("/ext/:id/:hash/*", async (c) => {
		if (c.req.header("authorization") !== undefined) return missing(c);
		const token = getCookie(c, cookieName);
		if (!token || !(await resolveSession(ctx, token))) return missing(c);
		const call = extensions?.enter();
		if (!call) return missing(c);
		try {
			const { web } = call.parts;
			const base = `${webBase(call.ext)}/`;
			if (!web || !c.req.path.startsWith(base)) return missing(c);
			const path = c.req.path.slice(base.length);
			if (!isPlainPath(path)) return missing(c);
			const file: unknown = await untilAbandoned(call, () => web.asset(path));
			if (!file) return missing(c);
			const served = servedAsset(file);
			if (!served) {
				// A year of `immutable` must never keep what is not a file.
				ctx.log.warn(
					`[ext:${call.ext.id}] web.asset("${path}") did not return { body: Uint8Array, type: string }: answering 404`,
				);
				return missing(c);
			}
			return c.body(served.body, 200, {
				"Content-Type": served.type,
				"Cache-Control": CHUNK_CACHE,
				// A sibling subdomain sends the cookie: it still may not embed the chunk.
				"Cross-Origin-Resource-Policy": "same-origin",
			});
		} catch (thrown) {
			if (wasAbandoned(thrown)) return unanswered(c);
			throw moduleError(call.ext.id, thrown);
		} finally {
			call.leave();
		}
	});

	return routes;
}
