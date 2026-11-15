import { getManagedAgent, getWorkspace } from "@cactusdeck/pulso-core";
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
	// An admin looks at an agent's sessions (the agent has no browser session of its own).
	routes.get("/agents/:id/mcp-connections", async (c) => {
		const agent = await getManagedAgent(
			ctx,
			requireActor(c.var.actor),
			c.req.param("id"),
		);
		// Without `id`: it starts with the token's prefix, which the admin has no use for.
		return c.json({
			sessions: mcp
				.connections(agent.id, agent.workspaceId)
				.map(({ id: _id, ...session }) => session),
		});
	});
	return routes;
}
