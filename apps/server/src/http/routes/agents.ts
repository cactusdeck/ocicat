import {
	appNameOf,
	createAgent,
	createAgentToken,
	disableAgent,
	enableAgent,
	listAgentSessions,
	listAgents,
	listAgentTokens,
	listUnattributedAgentTokens,
	resolveWorkspace,
	revokeAgentToken,
	setAgentInstructions,
	setAgentWebhook,
	undoEvent,
	undoSession,
	updateAgent,
} from "@ocicat/core";
import {
	type CreateAgentInput,
	type CreateTokenInput,
	OcicatError,
	type SetAgentWebhookInput,
	type UpdateAgentInput,
} from "@ocicat/shared";
import { Hono } from "hono";
import { selfGuard, webhookAddressCheck } from "../../webhooks";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { withWorkspace } from "./withWorkspace";

/**
 * Agent members (cookie session of an admin only: the allow-list keeps tokens
 * out), the agents' instructions, and undo for people and agents.
 */
export function agentRoutes({
	ctx,
	config,
	webhookLookup,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const lookup = webhookLookup ? { lookup: webhookLookup } : {};
	// The delivery loop's own rules, applied before saving (it checks again at each send).
	const checkAddress = webhookAddressCheck({
		isSelf: selfGuard(config, lookup),
		...lookup,
		appName: () => appNameOf(ctx),
	});

	routes.get("/workspaces/:ws/agents", async (c) =>
		c.json(await listAgents(ctx, requireActor(c.var.actor), c.req.param("ws"))),
	);

	routes.post("/workspaces/:ws/agents", async (c) => {
		const actor = requireActor(c.var.actor);
		const ws = c.req.param("ws");
		const agent = await createAgent(
			ctx,
			actor,
			withWorkspace<CreateAgentInput>(ws, await readJson(c)),
		);
		return c.json(agent, 201);
	});

	routes.patch("/agents/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateAgent(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateAgentInput>(c),
			),
		);
	});

	routes.post("/agents/:id/disable", async (c) =>
		c.json(
			await disableAgent(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.post("/agents/:id/enable", async (c) =>
		c.json(
			await enableAgent(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.get("/agents/:id/tokens", async (c) =>
		c.json(
			await listAgentTokens(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	routes.get("/workspaces/:ws/agent-tokens/unattributed", async (c) =>
		c.json(
			await listUnattributedAgentTokens(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
			),
		),
	);

	routes.post("/agents/:id/tokens", async (c) => {
		const actor = requireActor(c.var.actor);
		const created = await createAgentToken(
			ctx,
			actor,
			c.req.param("id"),
			await readJson<CreateTokenInput>(c),
		);
		return c.json(created, 201);
	});

	routes.delete("/agents/:id/tokens/:tokenId", async (c) => {
		await revokeAgentToken(
			ctx,
			requireActor(c.var.actor),
			c.req.param("id"),
			c.req.param("tokenId"),
		);
		return c.body(null, 204);
	});

	routes.put("/agents/:id/webhook", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await setAgentWebhook(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<SetAgentWebhookInput>(c),
				checkAddress,
			),
		);
	});

	routes.patch("/projects/:id/agent-instructions", async (c) => {
		const actor = requireActor(c.var.actor);
		const body = await readJson<{ agentInstructions?: unknown }>(c);
		if (typeof body?.agentInstructions !== "string")
			throw new OcicatError(
				"validation",
				{
					es: "Falta el texto de las instrucciones",
					en: "The instructions text is missing",
				},
				{ field: "agentInstructions" },
			);
		await setAgentInstructions(
			ctx,
			actor,
			c.req.param("id"),
			body.agentInstructions,
		);
		return c.body(null, 204);
	});

	routes.post("/events/:id/undo", async (c) =>
		c.json(await undoEvent(ctx, requireActor(c.var.actor), c.req.param("id"))),
	);

	routes.get("/workspaces/:ws/agent-sessions", async (c) =>
		c.json(
			await listAgentSessions(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
			),
		),
	);

	routes.post("/workspaces/:ws/agent-sessions/:sid/undo", async (c) => {
		const actor = requireActor(c.var.actor);
		const ws = await resolveWorkspace(ctx.db, c.req.param("ws"));
		// A token reaches only its own workspace; any other is as if it did not exist.
		if (
			actor.kind === "user" &&
			actor.token &&
			actor.token.workspaceId !== ws.id
		)
			throw new OcicatError("not_found", {
				es: "No encontramos esa sesión",
				en: "We could not find that session",
			});
		return c.json(await undoSession(ctx, actor, c.req.param("sid"), ws.id));
	});

	return routes;
}
