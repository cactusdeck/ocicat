import type { Context } from "hono";

type NodeBindings = { incoming?: { socket?: { remoteAddress?: string } } };

/**
 * The caller's address for rate limiting: the socket peer, or, only when the
 * operator says a proxy fronts the app, the first `X-Forwarded-For` hop.
 */
export function clientIp(c: Context, trustProxy: boolean): string {
	if (trustProxy) {
		const first = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
		if (first) return first;
	}
	const env = c.env as (NodeBindings & { server?: NodeBindings }) | undefined;
	const bindings = env?.server ?? env;
	return bindings?.incoming?.socket?.remoteAddress ?? "unknown";
}
