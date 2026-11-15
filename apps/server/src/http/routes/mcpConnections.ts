import { getWorkspace } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { type AppEnv, requireActor } from "../session";

/**
 * "Probar conexión": the signed-in person's own recent MCP sessions (client,
 * start, last call, tools used). Browser session only (the token allow-list
 * keeps tokens out); the list lives in memory and is announced live with a
 * targeted `mcp` event, so the web asks again when it changes.
 */
export function mcpConnectionRoutes({ ctx, mcp }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	routes.get("/workspaces/:ws/mcp-connections", async (c) => {
		const actor = requireActor(c.var.actor);
		const ws = await getWorkspace(ctx, actor, c.req.param("ws"));
		return c.json({
			sessions:
				actor.kind === "user" ? mcp.connections(actor.userId, ws.id) : [],
		});
	});
	return routes;
}
