import { getInstance } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { RouteDeps } from "../app";

export function instanceRoutes({ ctx, setupGate }: RouteDeps): Hono {
	const routes = new Hono();
	routes.get("/health", (c) => c.json({ ok: true }));
	routes.get("/instance", async (c) => {
		const instance = await getInstance(ctx);
		return c.json({
			...instance,
			setupTokenRequired: !instance.setupDone && setupGate.required(),
		});
	});
	return routes;
}
