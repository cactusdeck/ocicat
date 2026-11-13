import {
	createMemberPasswordResetLink,
	leaveWorkspace,
	listMembers,
	removeMember,
	setUserDisabled,
	updateMember,
} from "@cactusdeck/pulso-core";
import type { UpdateMemberInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function memberRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/members", async (c) =>
		c.json(
			await listMembers(ctx, requireActor(c.var.actor), c.req.param("ws")),
		),
	);

	routes.patch("/workspaces/:ws/members/:userId", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateMember(
				ctx,
				actor,
				c.req.param("ws"),
				c.req.param("userId"),
				await readJson<UpdateMemberInput>(c),
			),
		);
	});

	routes.delete("/workspaces/:ws/members/:userId", async (c) => {
		const actor = requireActor(c.var.actor);
		await removeMember(ctx, actor, c.req.param("ws"), c.req.param("userId"));
		return c.body(null, 204);
	});

	routes.post("/workspaces/:ws/leave", async (c) => {
		const actor = requireActor(c.var.actor);
		await leaveWorkspace(ctx, actor, c.req.param("ws"));
		return c.body(null, 204);
	});

	routes.post("/workspaces/:ws/members/:userId/password-reset", async (c) => {
		const actor = requireActor(c.var.actor);
		const link = await createMemberPasswordResetLink(
			ctx,
			actor,
			c.req.param("ws"),
			c.req.param("userId"),
		);
		return c.json(link, 201);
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

	return routes;
}
