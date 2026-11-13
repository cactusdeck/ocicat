import { existsSync } from "node:fs";
import type { Ctx } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { Config } from "../config";
import { handleError, notFound } from "./errors";
import { instanceRoutes } from "./routes/instance";
import { staticFiles } from "./static";

export type AppDeps = { ctx: Ctx; config: Config };

export function createApp(deps: AppDeps): Hono {
	const app = new Hono();

	app.use("*", async (c, next) => {
		await next();
		c.header("X-Content-Type-Options", "nosniff");
		c.header("Referrer-Policy", "same-origin");
		c.header("X-Frame-Options", "DENY");
	});

	app.route("/api/v1", instanceRoutes(deps));

	if (deps.config.webDir && existsSync(deps.config.webDir)) {
		app.get("*", staticFiles(deps.config.webDir));
	}

	app.notFound(notFound);
	app.onError(handleError);
	return app;
}
