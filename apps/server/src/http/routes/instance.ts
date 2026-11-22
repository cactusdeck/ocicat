import { getInstance } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import { publishedExtension } from "../../extensions/published";
import type { RouteDeps } from "../app";

export function instanceRoutes({
	ctx,
	config,
	setupGate,
	extensions,
}: RouteDeps): Hono {
	const routes = new Hono();
	// Which database, never where it is (host, version or name).
	routes.get("/health", (c) => c.json({ ok: true, database: ctx.dialect }));
	routes.get("/instance", async (c) => {
		const instance = await getInstance(ctx);
		const { extension, methods } =
			extensions?.published() ?? publishedExtension(null);
		return c.json({
			...instance,
			auth: { ...instance.auth, methods },
			extension,
			setupTokenRequired: !instance.setupDone && setupGate.required(),
			timeZone: config.timeZone,
		});
	});
	return routes;
}
