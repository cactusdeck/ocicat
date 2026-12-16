import {
	assertCanImport,
	cancelImport,
	getImport,
	listImports,
	startImport,
	uploadImport,
} from "@ocicat/core";
import { IMPORT_MAX_BYTES } from "@ocicat/shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readJson } from "../body";
import { type AppEnv, requireActor } from "../session";
import { uploaderOf } from "../uploadGate";

/** A review names every project, status and person of the file: bigger than most bodies. */
const START_BODY_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Imports (Integraciones → Importar): an admin of the workspace with a
 * browser session only (the bearer allow-list keeps tokens out, and core
 * refuses them too). The upload is the raw file (≤ 25 MB), streamed to the
 * file store; the import runner reads and writes it in the background.
 */
export function importRoutes({
	ctx,
	limits,
	uploads,
	imports,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/workspaces/:ws/imports", async (c) => {
		const actor = requireActor(c.var.actor);
		// Access first: nothing is read for someone who may not import here.
		const ws = await assertCanImport(ctx, actor, c.req.param("ws"));
		const job = await uploads.stream(
			c,
			{ userId: uploaderOf(actor), workspaceId: ws.id },
			IMPORT_MAX_BYTES,
			(body) =>
				uploadImport(
					ctx,
					actor,
					ws.id,
					{
						source: c.req.query("source") ?? "",
						fileName: c.req.query("name") ?? "",
					},
					body,
				),
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (job instanceof Response) return job;
		imports.kick();
		return c.json(job, 201);
	});

	routes.get("/workspaces/:ws/imports", async (c) =>
		c.json(
			await listImports(ctx, requireActor(c.var.actor), c.req.param("ws")),
		),
	);

	routes.get("/imports/:id", async (c) =>
		c.json(await getImport(ctx, requireActor(c.var.actor), c.req.param("id"))),
	);

	routes.post("/imports/:id/start", async (c) => {
		const actor = requireActor(c.var.actor);
		const job = await startImport(
			ctx,
			actor,
			c.req.param("id"),
			await readJson(c, START_BODY_MAX_BYTES),
		);
		imports.kick();
		return c.json(job);
	});

	routes.post("/imports/:id/cancel", async (c) =>
		c.json(
			await cancelImport(ctx, requireActor(c.var.actor), c.req.param("id")),
		),
	);

	return routes;
}
