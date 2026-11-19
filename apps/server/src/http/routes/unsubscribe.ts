import { confirmUnsubscribe } from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { clientIp } from "../clientIp";
import type { AppEnv } from "../session";

/**
 * "Dejar de recibir estos correos". The address in a mail's `List-Unsubscribe`
 * header is `/api/v1/unsubscribe/:token`: a POST there (the one-click of RFC
 * 8058, from the mail provider: no session, any Origin, any body) turns it off;
 * a GET (someone opening the address) goes to the page `/unsubscribe/:token`,
 * whose button makes that same POST.
 */
export function unsubscribeRoutes({
	ctx,
	config,
	limits,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/unsubscribe/:token", async (c) => {
		limits.unsubscribe.hit(clientIp(c, config.trustProxy));
		// The body ("List-Unsubscribe=One-Click") and its type are ignored.
		return c.json(await confirmUnsubscribe(ctx, c.req.param("token")));
	});

	routes.get("/unsubscribe/:token", (c) =>
		c.redirect(
			`${config.publicUrl}/unsubscribe/${encodeURIComponent(c.req.param("token"))}`,
			303,
		),
	);

	return routes;
}
