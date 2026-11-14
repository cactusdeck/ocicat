import {
	createView,
	deleteView,
	listViews,
	updateView,
} from "@cactusdeck/pulso-core";
import type {
	CreateViewInput,
	UpdateViewInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { withWorkspace } from "./withWorkspace";

export function viewRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/views", async (c) =>
		c.json(
			await listViews(ctx, requireActor(c.var.actor), {
				workspaceId: c.req.param("ws"),
				projectId: c.req.query("projectId") ?? null,
			}),
		),
	);

	routes.post("/workspaces/:ws/views", async (c) => {
		const actor = requireActor(c.var.actor);
		const body = await readJson(c);
		const view = await createView(
			ctx,
			actor,
			withWorkspace<CreateViewInput>(c.req.param("ws"), body),
		);
		return c.json(view, 201);
	});

	routes.patch("/views/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateView(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateViewInput>(c),
			),
		);
	});

	routes.delete("/views/:id", async (c) => {
		await deleteView(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	return routes;
}
