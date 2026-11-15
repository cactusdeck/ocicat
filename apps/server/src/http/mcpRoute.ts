import { Hono } from "hono";
import { cors } from "hono/cors";
import type { RouteDeps } from "./app";
import type { AppEnv } from "./session";

/**
 * `/mcp`: Streamable HTTP, Bearer only. Outside `/api`: no session middleware
 * and no Origin check (there is no cookie to forge). CORS is open because the
 * only credential is the `Authorization` header a page must add itself.
 */
export function mcpRoutes({ mcp, config }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	routes.use(
		"/mcp",
		cors({
			origin: "*",
			allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
			allowHeaders: [
				"Content-Type",
				"Accept",
				"Authorization",
				"Mcp-Session-Id",
				"Mcp-Protocol-Version",
				"Last-Event-ID",
			],
			exposeHeaders: ["Mcp-Session-Id", "WWW-Authenticate"],
			maxAge: 600,
		}),
	);
	routes.all("/mcp", (c) => mcp.handle(c, config.publicUrl));
	return routes;
}
