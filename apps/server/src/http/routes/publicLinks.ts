import {
	createPublicLink,
	getPublicLink,
	readPublicBoard,
	revokePublicLink,
} from "@cactusdeck/pulso-core";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { clientIp } from "../clientIp";
import { notFound } from "../errors";
import { type AppEnv, requireActor } from "../session";
import { PUBLIC_BOARD_HEADERS } from "../static";

/**
 * A project's read-only public link. Managing it (`/projects/:id/public-link`)
 * needs `project.share`: a workspace admin's, never a token's (none of these
 * routes is in the Bearer allow-list). Reading the board
 * (`/public/boards/:token`) needs nothing but the link.
 */
export function publicLinkRoutes({
	ctx,
	config,
	limits,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/projects/:id/public-link", async (c) =>
		c.json({
			link: await getPublicLink(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
			),
		}),
	);

	routes.post("/projects/:id/public-link", async (c) =>
		c.json(
			await createPublicLink(ctx, requireActor(c.var.actor), c.req.param("id")),
			201,
		),
	);

	routes.delete("/projects/:id/public-link", async (c) => {
		await revokePublicLink(ctx, requireActor(c.var.actor), c.req.param("id"));
		return c.body(null, 204);
	});

	// Every answer of the public API, errors and 429s too: not indexed, not cached, no referrer.
	routes.use("/public/*", async (c, next) => {
		await next();
		for (const [name, value] of Object.entries(PUBLIC_BOARD_HEADERS))
			c.header(name, value);
	});

	/**
	 * The board behind a link, for anyone: no session, no Origin, no CORS.
	 * Every link that opens nothing gets the 404 of a route that does not
	 * exist, byte for byte, and counts against `publicLinkMiss` (30 per IP);
	 * a live one counts against `publicLink` (600 per IP) before the board is
	 * read, so an address blocked for probing still reads a good link.
	 */
	routes.get("/public/boards/:token", async (c) => {
		const ip = clientIp(c, config.trustProxy);
		try {
			return c.json(
				await readPublicBoard(ctx, c.req.param("token"), {
					admit: () => limits.publicLink.hit(ip),
				}),
			);
		} catch (e) {
			if (!(e instanceof PulsoError) || e.code !== "not_found") throw e;
			limits.publicLinkMiss.hit(ip);
			return notFound(c);
		}
	});

	return routes;
}
