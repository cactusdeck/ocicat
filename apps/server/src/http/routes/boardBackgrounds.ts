import {
	clearBoardBackground,
	getBoardBackground,
	loadProjectFor,
	setBoardBackgroundImage,
} from "@ocicat/core";
import { BOARD_BACKGROUND_MAX_BYTES } from "@ocicat/shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { matches, notModified } from "../conditional";
import { type AppEnv, requireActor } from "../session";
import { uploaderOf } from "../uploadGate";

/** Private to whoever can read the project: the browser may keep it, a shared cache may not. */
const CACHE = "private, max-age=86400";

export function boardBackgroundRoutes({
	ctx,
	limits,
	uploads,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/projects/:id/background", async (c) => {
		const actor = requireActor(c.var.actor);
		const projectId = c.req.param("id");
		// Access first: nothing is read for someone who may not manage this.
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
		);
		// The body goes to the file store as it arrives, never whole in memory.
		const detail = await uploads.stream(
			c,
			{ userId: uploaderOf(actor), workspaceId: project.workspaceId },
			BOARD_BACKGROUND_MAX_BYTES,
			(body) =>
				setBoardBackgroundImage(
					ctx,
					actor,
					projectId,
					{ contentType: c.req.header("content-type") },
					body,
				),
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (detail instanceof Response) return detail;
		return c.json(detail, 201);
	});

	routes.delete("/projects/:id/background", async (c) =>
		c.json(
			await clearBoardBackground(
				ctx,
				requireActor(c.var.actor),
				c.req.param("id"),
			),
		),
	);

	routes.get("/projects/:id/background", async (c) => {
		const found = await getBoardBackground(
			ctx,
			requireActor(c.var.actor),
			c.req.param("id"),
		);
		if (matches(c, found.etag)) {
			await found.body.cancel().catch(() => {});
			return notModified(c, found.etag, CACHE);
		}
		// A client that goes away cancels the stream, which closes the file.
		return c.body(found.body as ReadableStream<Uint8Array>, 200, {
			"Content-Type": found.contentType,
			"Content-Length": String(found.size),
			ETag: found.etag,
			"Cache-Control": CACHE,
			"Cross-Origin-Resource-Policy": "same-origin",
			"Content-Security-Policy": "sandbox; default-src 'none'",
		});
	});

	return routes;
}
