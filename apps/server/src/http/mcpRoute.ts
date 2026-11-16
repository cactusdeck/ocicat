import { Hono } from "hono";
import type { RouteDeps } from "./app";
import { clientIp } from "./clientIp";
import type { AppEnv } from "./session";

/**
 * `/mcp`: Streamable HTTP, Bearer only. Outside `/api`: no session middleware
 * and no Origin check (there is no cookie to forge). No CORS: browser MCP
 * clients are out of E1 (ruling R17); the 600 requests a minute per token apply.
 */
export function mcpRoutes({ mcp, config, limits }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	routes.all("/mcp", (c) =>
		mcp.handle(c, config.publicUrl, limits.token, () =>
			limits.badBearer.hit(clientIp(c, config.trustProxy)),
		),
	);
	return routes;
}
