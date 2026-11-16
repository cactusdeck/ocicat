import {
	createTemplate,
	deleteTemplate,
	getTemplate,
	listTemplates,
	updateTemplate,
} from "@cactusdeck/pulso-core";
import type {
	CreateTemplateInput,
	UpdateTemplateInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function templateRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/projects/:id/templates", async (c) =>
		c.json(
			await listTemplates(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.post("/projects/:id/templates", async (c) => {
		const actor = requireActor(c.var.actor);
		const template = await createTemplate(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateTemplateInput>(c),
		);
		return c.json(template, 201);
	});

	routes.get("/templates/:id", async (c) =>
		c.json(
			await getTemplate(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.patch("/templates/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateTemplate(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateTemplateInput>(c),
			),
		);
	});

	routes.delete("/templates/:id", async (c) => {
		await deleteTemplate(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	return routes;
}
