import {
	addTeamMember,
	createTeam,
	deleteTeam,
	listTeams,
	removeTeamMember,
	updateTeam,
} from "@cactusdeck/pulso-core";
import type {
	CreateTeamInput,
	UpdateTeamInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function teamRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/teams", async (c) =>
		c.json(await listTeams(ctx, requireActor(c.var.actor), c.req.param("ws"))),
	);

	routes.post("/workspaces/:ws/teams", async (c) => {
		const actor = requireActor(c.var.actor);
		const team = await createTeam(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateTeamInput>(c),
		);
		return c.json(team, 201);
	});

	routes.patch("/teams/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateTeam(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateTeamInput>(c),
			),
		);
	});

	routes.delete("/teams/:id", async (c) => {
		await deleteTeam(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	routes.put("/teams/:id/members/:userId", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await addTeamMember(ctx, actor, c.req.param("id"), c.req.param("userId")),
		);
	});

	routes.delete("/teams/:id/members/:userId", async (c) => {
		const actor = requireActor(c.var.actor);
		await removeTeamMember(
			ctx,
			actor,
			c.req.param("id"),
			c.req.param("userId"),
		);
		return c.body(null, 204);
	});

	return routes;
}
