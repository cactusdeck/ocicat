import { assertCan, resolveSession } from "@cactusdeck/pulso-core";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { getPath } from "hono/utils/url";
import { isPlainPath, webBase } from "../../extensions/published";
import type {
	ExtEnv,
	ExtensionStatus,
	ExtRoutes,
} from "../../extensions/types";
import type { RouteDeps } from "../app";
import { handleError, notFound } from "../errors";
import { type AppEnv, requireActor, SESSION_COOKIE } from "../session";

const API_EXT = "/api/v1/ext";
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
 * The request as the module sees it, its path cut after `/api/v1/ext/<id>`;
 * `null` when it is not this extension's, or when the cut path would read
 * differently from the one the token rules were checked on.
 */
function moduleRequest(c: Context<AppEnv>, id: string): Request | null {
	const prefix = `${API_EXT}/${id}`;
	if (!METHODS.has(c.req.method) || !c.req.path.startsWith(`${prefix}/`))
		return null;
	const url = new URL(c.req.url);
	// The comparison below refuses what this cut gets wrong (an encoded prefix, dot segments).
	url.pathname = url.pathname.slice(prefix.length);
	const request = new Request(url.href, c.req.raw);
	return getPath(request) === c.req.path.slice(prefix.length) ? request : null;
}

/** `res`, calling `leave` when its body has been sent, has failed or was abandoned. */
function untilSent(res: Response, leave: () => void): Response {
	if (!res.body) {
		leave();
		return res;
	}
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	// A failure reaches the reader through `readable`.
	res.body.pipeTo(writable).then(leave, leave);
	return new Response(readable, res);
}

/**
 * The active extension's state, for the installation's administrators, and
 * the fixed dispatcher to its routes. Mounted after Pulso's own `/api/v1`
 * routes: a request here already passed the Bearer rules, the Origin check
 * and the session.
 */
export function extensionRoutes({ ctx, extensions }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const mounted = new WeakMap<ExtRoutes, Hono<ExtEnv>>();

	routes.get("/admin/extension", async (c) => {
		await assertCan(ctx, requireActor(c.var.actor), "instance.manage", {
			type: "instance",
		});
		const status: ExtensionStatus = extensions?.status() ?? { state: "none" };
		return c.json(status);
	});

	// `/ext/:id` without a slash matches too, and is the same 404.
	routes.all("/ext/:id/*", async (c) => {
		const call = extensions?.enter();
		if (!call) return notFound(c);
		try {
			const own = call.parts.routes;
			const request = own ? moduleRequest(c, call.ext.id) : null;
			if (!own || !request) {
				call.leave();
				return notFound(c);
			}
			let app = mounted.get(own);
			if (!app) {
				app = mount(own);
				mounted.set(own, app);
			}
			const res = await app.fetch(request, { actor: c.var.actor });
			return untilSent(res, call.leave);
		} catch (err) {
			call.leave();
			throw err;
		}
	});

	return routes;
}

/**
 * The extension's web chunk, `/ext/<id>/<hash>/<path>`. Outside `/api`, so it
 * reads the cookie itself: without a live session (or with any
 * `Authorization`) there is nothing here.
 */
export function extensionAssetRoutes({
	ctx,
	extensions,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	const missing = (c: Context) => {
		// Never let a cache keep the 404 of a signed-out visitor at the chunk's address.
		c.header("Cache-Control", "no-store");
		return notFound(c);
	};

	routes.get("/ext/:id/:hash/*", async (c) => {
		if (c.req.header("authorization") !== undefined) return missing(c);
		const token = getCookie(c, SESSION_COOKIE);
		if (!token || !(await resolveSession(ctx, token))) return missing(c);
		const call = extensions?.enter();
		if (!call) return missing(c);
		try {
			const { web } = call.parts;
			const base = `${webBase(call.ext)}/`;
			if (!web || !c.req.path.startsWith(base)) return missing(c);
			const path = c.req.path.slice(base.length);
			if (!isPlainPath(path)) return missing(c);
			const file = await web.asset(path);
			if (!file) return missing(c);
			return c.body(new Uint8Array(file.body), 200, {
				"Content-Type": file.type,
				"Cache-Control": CHUNK_CACHE,
				// A sibling subdomain sends the cookie: it still may not embed the chunk.
				"Cross-Origin-Resource-Policy": "same-origin",
			});
		} finally {
			call.leave();
		}
	});

	return routes;
}
