import {
	createMilestone,
	deleteMilestone,
	getMilestone,
	listMilestones,
	updateMilestone,
} from "@cactusdeck/pulso-core";
import type {
	CreateMilestoneInput,
	UpdateMilestoneInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { includeOf } from "./include";

export function milestoneRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/milestones", async (c) =>
		c.json(
			await listMilestones(ctx, requireActor(c.var.actor), c.req.param("ws"), {
				include: includeOf(c),
			}),
		),
	);

	routes.post("/workspaces/:ws/milestones", async (c) => {
		const actor = requireActor(c.var.actor);
		const milestone = await createMilestone(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateMilestoneInput>(c),
		);
		return c.json(milestone, 201);
	});

	routes.get("/milestones/:id", async (c) =>
		c.json(
			await getMilestone(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.patch("/milestones/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateMilestone(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateMilestoneInput>(c),
			),
		);
	});

	routes.delete("/milestones/:id", async (c) => {
		await deleteMilestone(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	return routes;
}
