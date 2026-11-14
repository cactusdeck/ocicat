import {
	createToken,
	listTokens,
	resolveWorkspace,
	revokeToken,
} from "@cactusdeck/pulso-core";
import type { CreateTokenInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { withWorkspace } from "./withWorkspace";

/** Personal tokens: the services accept only a browser session, so a token can never mint or revoke tokens. */
export function tokenRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/tokens", async (c) =>
		c.json(await listTokens(ctx, requireActor(c.var.actor), c.req.param("ws"))),
	);

	routes.post("/workspaces/:ws/tokens", async (c) => {
		const actor = requireActor(c.var.actor);
		// The path may name the workspace by slug; the service compares ids.
		const ws = await resolveWorkspace(ctx.db, c.req.param("ws"));
		const created = await createToken(
			ctx,
			actor,
			ws.id,
			withWorkspace<CreateTokenInput>(ws.id, await readJson(c)),
		);
		return c.json(created, 201);
	});

	routes.delete("/tokens/:id", async (c) => {
		await revokeToken(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	return routes;
}
