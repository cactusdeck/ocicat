import { setSubscription } from "@cactusdeck/pulso-core";
import type { SubscriptionTarget } from "@cactusdeck/pulso-shared";
import { type Context, Hono } from "hono";
import type { RouteDeps } from "../app";
import { type AppEnv, requireActor } from "../session";

/**
 * Following a task or a project (session only: `bearer.ts` keeps tokens out,
 * and the service refuses them too). PUT follows; DELETE unfollows (a task
 * stays `muted`, a project goes back to `none`). Answers `{ state }`.
 */
export function subscriptionRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const set = async (
		c: Context<AppEnv>,
		type: SubscriptionTarget["type"],
		follow: boolean,
	) =>
		c.json(
			await setSubscription(
				ctx,
				requireActor(c.var.actor),
				{ type, id: c.req.param("id") ?? "" },
				follow,
			),
		);

	routes.put("/tasks/:id/subscription", (c) => set(c, "task", true));
	routes.delete("/tasks/:id/subscription", (c) => set(c, "task", false));
	routes.put("/projects/:id/subscription", (c) => set(c, "project", true));
	routes.delete("/projects/:id/subscription", (c) => set(c, "project", false));
	return routes;
}
