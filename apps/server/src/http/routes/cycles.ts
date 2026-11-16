import {
	closeCycle,
	createCycle,
	deleteCycle,
	getCycle,
	listCycles,
	updateCycle,
} from "@cactusdeck/pulso-core";
import type {
	CreateCycleInput,
	UpdateCycleInput,
} from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { todayIn } from "../../cycleJobs";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { includeOf } from "./include";

export function cycleRoutes({ ctx, config }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	/** The caller's day (`?today=`, checked by the service) or the server's own. */
	const todayOf = (c: Context<AppEnv>) => ({
		today: c.req.query("today") ?? todayIn(config.timeZone, ctx.now()),
	});

	routes.get("/projects/:id/cycles", async (c) =>
		c.json(
			await listCycles(ctx, requireActor(c.var.actor), c.req.param("id"), {
				...todayOf(c),
				include: includeOf(c),
			}),
		),
	);

	routes.post("/projects/:id/cycles", async (c) => {
		const actor = requireActor(c.var.actor);
		const cycle = await createCycle(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateCycleInput>(c),
			todayOf(c),
		);
		return c.json(cycle, 201);
	});

	routes.get("/cycles/:id", async (c) =>
		c.json(
			await getCycle(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
				todayOf(c),
			),
		),
	);

	routes.patch("/cycles/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateCycle(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateCycleInput>(c),
				todayOf(c),
			),
		);
	});

	routes.delete("/cycles/:id", async (c) => {
		await deleteCycle(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	routes.post("/cycles/:id/close", async (c) =>
		c.json(
			await closeCycle(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
				todayOf(c),
			),
		),
	);

	return routes;
}
