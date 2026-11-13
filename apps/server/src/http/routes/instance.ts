import { getInstance } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { AppDeps } from "../app";

export function instanceRoutes({ ctx }: AppDeps): Hono {
	const routes = new Hono();
	routes.get("/health", (c) => c.json({ ok: true }));
	routes.get("/instance", async (c) => c.json(await getInstance(ctx)));
	return routes;
}
