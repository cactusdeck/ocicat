import {
	countFieldUsage,
	createCustomField,
	deleteCustomField,
	listCustomFields,
	moveCustomField,
	updateCustomField,
} from "@cactusdeck/pulso-core";
import type {
	CreateCustomFieldInput,
	MoveCustomFieldInput,
	UpdateCustomFieldInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function customFieldRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/projects/:id/fields", async (c) =>
		c.json(
			await listCustomFields(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.post("/projects/:id/fields", async (c) => {
		const actor = requireActor(c.var.actor);
		const field = await createCustomField(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateCustomFieldInput>(c),
		);
		return c.json(field, 201);
	});

	routes.patch("/fields/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateCustomField(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateCustomFieldInput>(c),
			),
		);
	});

	routes.post("/fields/:id/move", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await moveCustomField(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<MoveCustomFieldInput>(c),
			),
		);
	});

	routes.get("/fields/:id/usage", async (c) => {
		const actor = requireActor(c.var.actor);
		const option = c.req.query("option");
		return c.json({
			count: await countFieldUsage(
				ctx,
				actor,
				c.req.param("id"),
				option || undefined,
			),
		});
	});

	routes.delete("/fields/:id", async (c) => {
		await deleteCustomField(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	return routes;
}
