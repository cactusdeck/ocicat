import { listRoadmap } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { type AppEnv, requireActor } from "../session";

export function roadmapRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/roadmap", async (c) =>
		c.json(
			await listRoadmap(ctx, requireActor(c.var.actor), c.req.param("ws")),
		),
	);

	return routes;
}
