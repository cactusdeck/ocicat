import {
	appNameOf,
	createWebhook,
	deleteWebhook,
	listWebhookDeliveries,
	listWebhooks,
	pingWebhook,
	redeliver,
	updateWebhook,
} from "@cactusdeck/pulso-core";
import type {
	CreateWebhookInput,
	UpdateWebhookInput,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import { selfGuard, webhookAddressCheck } from "../../webhooks";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

/**
 * Workspace webhooks (Integraciones → Webhooks): an admin of the workspace
 * with a browser session only (the bearer allow-list keeps tokens out, and
 * core refuses them too). "Probar" and "Reenviar" answer with the delivery's
 * result: the runner sends it at once.
 */
export function webhookRoutes({
	ctx,
	config,
	webhookLookup,
	webhooks,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const lookup = webhookLookup ? { lookup: webhookLookup } : {};
	// The sender's own rules, applied before saving (it checks again at each send).
	const checkAddress = webhookAddressCheck({
		isSelf: selfGuard(config, lookup),
		...lookup,
		appName: () => appNameOf(ctx),
	});

	routes.get("/workspaces/:ws/webhooks", async (c) =>
		c.json(
			await listWebhooks(ctx, requireActor(c.var.actor), c.req.param("ws")),
		),
	);

	routes.post("/workspaces/:ws/webhooks", async (c) => {
		const actor = requireActor(c.var.actor);
		const made = await createWebhook(
			ctx,
			actor,
			c.req.param("ws"),
			await readJson<CreateWebhookInput>(c),
			checkAddress,
		);
		return c.json(made, 201);
	});

	routes.patch("/webhooks/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await updateWebhook(
				ctx,
				actor,
				c.req.param("id"),
				await readJson<UpdateWebhookInput>(c),
				checkAddress,
			),
		);
	});

	routes.delete("/webhooks/:id", async (c) => {
		await deleteWebhook(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	routes.post("/webhooks/:id/ping", async (c) => {
		const id = await pingWebhook(
			ctx,
			requireActor(c.var.actor),
			c.req.param("id"),
		);
		return c.json(await webhooks.deliverNow(id));
	});

	routes.get("/webhooks/:id/deliveries", async (c) =>
		c.json(
			await listWebhookDeliveries(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
			),
		),
	);

	routes.post("/webhook-deliveries/:id/redeliver", async (c) => {
		const id = await redeliver(
			ctx,
			requireActor(c.var.actor),
			c.req.param("id"),
		);
		return c.json(await webhooks.deliverNow(id));
	});

	return routes;
}
