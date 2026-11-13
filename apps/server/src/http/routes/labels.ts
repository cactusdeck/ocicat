import {
	createLabel,
	deleteLabel,
	listLabels,
	updateLabel,
} from "@cactusdeck/pulso-core";
import type {
	CreateLabelInput,
	UpdateLabelInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function labelRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/labels", async (c) =>
		c.json(await listLabels(ctx, requireActor(c.var.actor), c.req.param("ws"))),
	);

	routes.post("/workspaces/:ws/labels", async (c) => {
		const actor = requireActor(c.var.actor);
		const label = await createLabel(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateLabelInput>(c),
		);
		return c.json(label, 201);
	});

	routes.patch("/labels/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateLabel(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateLabelInput>(c),
			),
		);
	});

	routes.delete("/labels/:id", async (c) => {
		await deleteLabel(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	return routes;
}
