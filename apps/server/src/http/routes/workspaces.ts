import {
	createWorkspace,
	getWorkspace,
	liftTokenWriteGuard,
	listWorkspaces,
	updateWorkspace,
} from "@cactusdeck/pulso-core";
import type {
	CreateWorkspaceInput,
	UpdateWorkspaceInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function workspaceRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces", async (c) =>
		c.json(await listWorkspaces(ctx, requireActor(c.var.actor))),
	);

	routes.post("/workspaces", async (c) => {
		const actor = requireActor(c.var.actor);
		const created = await createWorkspace(
			ctx,
			actor,
			await readJson<CreateWorkspaceInput>(c),
		);
		return c.json(created, 201);
	});

	routes.get("/workspaces/:ws", async (c) =>
		c.json(
			await getWorkspace(ctx, requireActor(c.var.actor), c.req.param("ws")),
		),
	);

	routes.patch("/workspaces/:ws", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateWorkspace(
				ctx,
				actor,
				c.req.param("ws"),
				await readJson<UpdateWorkspaceInput>(c),
			),
		);
	});

	// Settings → Agents & MCP, "Resume": a session only (not in the Bearer allow-list).
	routes.delete("/workspaces/:ws/token-write-guard", async (c) => {
		await liftTokenWriteGuard(
			ctx,
			requireActor(c.var.actor),
			c.req.param("ws"),
		);
		return c.body(null, 204);
	});

	return routes;
}
