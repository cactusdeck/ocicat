import type { Context, MiddlewareHandler } from "hono";
import type { ExtensionHost } from "../extensions/host";
import type { AppEnv } from "./session";

type NodeBindings = { incoming?: { url?: string } };

/**
 * The path as it was sent, before anything decoded or normalized it: node's
 * request target when there is one, else the URL's, unparsed.
 */
function sentPath(c: Context): string | undefined {
	const env = c.env as (NodeBindings & { server?: NodeBindings }) | undefined;
	const target = (env?.server ?? env)?.incoming?.url;
	if (target !== undefined) return target.split("?")[0];
	return /^[^:]+:\/\/[^/]*([^?#]*)/.exec(c.req.url)?.[1];
}

/**
 * Marks a POST to one of the active extension's `publicPosts`, sent to the
 * byte as declared. Only those skip the Bearer rules, the Origin check and
 * the session (`unlessPublicPost`), and they are nobody's from here on. Any
 * other spelling takes the ordinary way, and the dispatcher then refuses it.
 */
export function markPublicPost(
	extensions: Pick<ExtensionHost, "publicPosts"> | undefined,
): MiddlewareHandler<AppEnv> {
	return async (c, next) => {
		if (c.req.method === "POST") {
			const paths = extensions?.publicPosts() ?? [];
			const sent = paths.length > 0 ? sentPath(c) : undefined;
			const isPublic = paths.some(
				(path) => sent === `/api/v1${path}` && c.req.path === sent,
			);
			if (isPublic) {
				c.set("publicPost", true);
				c.set("bearer", null);
				c.set("actor", null);
				c.set("user", null);
				c.set("sessionToken", null);
			}
		}
		await next();
	};
}

/** `middleware`, except for what `markPublicPost` marked. */
export function unlessPublicPost(
	middleware: MiddlewareHandler<AppEnv>,
): MiddlewareHandler<AppEnv> {
	return (c, next) => (c.get("publicPost") ? next() : middleware(c, next));
}
