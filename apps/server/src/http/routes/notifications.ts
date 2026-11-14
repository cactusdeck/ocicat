import {
	listNotifications,
	markNotifications,
	unreadCount,
} from "@cactusdeck/pulso-core";
import type { MarkNotificationsInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";

export function notificationRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/workspaces/:ws/notifications", async (c) =>
		c.json(
			await listNotifications(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
				c.req.query(),
			),
		),
	);

	routes.get("/workspaces/:ws/notifications/unread", async (c) =>
		c.json({
			unread: await unreadCount(
				ctx,
				requireActor(c.var.actor),
				c.req.param("ws"),
			),
		}),
	);

	routes.post("/workspaces/:ws/notifications/read", async (c) => {
		const actor = requireActor(c.var.actor);
		return c.json(
			await markNotifications(
				ctx,
				actor,
				c.req.param("ws"),
				await readJson<MarkNotificationsInput>(c),
			),
		);
	});

	return routes;
}
