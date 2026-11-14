import {
	claimWorkspaceAdmin,
	createUserResetLink,
	listInstanceUsers,
	listInstanceWorkspaces,
	setInstanceAdmin,
	setUserDisabled,
} from "@cactusdeck/pulso-core";
import type { SetInstanceAdminInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

/** Installation-wide administration. Every service demands `instance.manage`. */
export function adminRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/admin/users", async (c) =>
		c.json(await listInstanceUsers(ctx, requireActor(c.var.actor))),
	);

	routes.put("/admin/users/:userId/instance-admin", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await setInstanceAdmin(
				ctx,
				actor,
				c.req.param("userId"),
				await readJson<SetInstanceAdminInput>(c),
			),
		);
	});

	routes.post("/admin/users/:userId/disable", async (c) => {
		const actor = requireActor(c.var.actor);
		await setUserDisabled(ctx, actor, c.req.param("userId"), true);
		return c.body(null, 204);
	});

	routes.post("/admin/users/:userId/enable", async (c) => {
		const actor = requireActor(c.var.actor);
		await setUserDisabled(ctx, actor, c.req.param("userId"), false);
		return c.body(null, 204);
	});

	routes.post("/admin/users/:userId/password-reset", async (c) => {
		const actor = requireActor(c.var.actor);
		const link = await createUserResetLink(ctx, actor, c.req.param("userId"));
		return c.json(link, 201);
	});

	routes.get("/admin/workspaces", async (c) =>
		c.json(await listInstanceWorkspaces(ctx, requireActor(c.var.actor))),
	);

	routes.post("/admin/workspaces/:ws/claim", async (c) => {
		const actor = requireActor(c.var.actor);
		await claimWorkspaceAdmin(ctx, actor, c.req.param("ws"));
		return c.body(null, 204);
	});

	return routes;
}
