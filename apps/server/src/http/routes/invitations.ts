import {
	acceptInvitation,
	createInvitation,
	listInvitations,
	previewInvitation,
	revokeInvitation,
} from "@cactusdeck/pulso-core";
import type {
	AcceptInvitationInput,
	CreateInvitationInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { clientIp } from "../clientIp";
import { type AppEnv, requireActor, setSessionCookie } from "../session";

export function invitationRoutes({
	ctx,
	config,
	limits,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/invitations", async (c) =>
		c.json(
			await listInvitations(ctx, requireActor(c.var.actor), c.req.param("ws")),
		),
	);

	routes.post("/workspaces/:ws/invitations", async (c) => {
		const actor = requireActor(c.var.actor);
		const created = await createInvitation(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateInvitationInput>(c),
		);
		return c.json(created, 201);
	});

	routes.delete("/invitations/:id", async (c) => {
		await revokeInvitation(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	routes.get("/invitations/by-token/:token", async (c) => {
		limits.invitation.hit(clientIp(c, config.trustProxy));
		return c.json(await previewInvitation(ctx, c.req.param("token")));
	});

	routes.post("/invitations/by-token/:token/accept", async (c) => {
		limits.invitation.hit(clientIp(c, config.trustProxy));
		const { sessionToken, ...result } = await acceptInvitation(
			ctx,
			c.var.actor,
			c.req.param("token"),
			await readJson<AcceptInvitationInput>(c),
		);
		if (sessionToken) setSessionCookie(c, config, sessionToken);
		return c.json(result);
	});

	return routes;
}
