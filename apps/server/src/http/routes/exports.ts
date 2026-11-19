import {
	exportProjectJson,
	exportTasksCsv,
	exportWorkspaceJson,
	loadProjectFor,
	resolveWorkspace,
} from "@cactusdeck/pulso-core";
import { exportFileName } from "@cactusdeck/pulso-shared";
import { type Context, Hono } from "hono";
import { todayIn } from "../../cycleJobs";
import type { RouteDeps } from "../app";
import { type AppEnv, requireActor } from "../session";

const CONTENT_TYPES = {
	json: "application/json; charset=utf-8",
	csv: "text/csv; charset=utf-8",
} as const;

type Format = keyof typeof CONTENT_TYPES;

/**
 * Integraciones → Exportar and the project's "Exportar" menu: downloads that
 * stream straight from core, a chunk per page of tasks, with the reader's pace
 * (nothing is built in memory, nothing runs in the background). The workspace
 * is its admin's; a project, anyone who reads it. Browser session only: the
 * bearer allow-list keeps tokens out and core refuses them too.
 */
export function exportRoutes({ ctx, config }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	/**
	 * Takes the first chunk before answering, so a refusal (403, 404) is an
	 * ordinary error response; then streams the rest as the client reads.
	 */
	async function download(
		c: Context<AppEnv>,
		format: Format,
		chunks: AsyncGenerator<string>,
		nameOf: () => Promise<string>,
	): Promise<Response> {
		const first = await chunks.next();
		let fileName: string;
		try {
			fileName = exportFileName(
				await nameOf(),
				todayIn(config.timeZone, ctx.now()),
				format,
			);
		} catch (e) {
			await chunks.return(undefined);
			throw e;
		}
		const encoder = new TextEncoder();
		let pending: IteratorResult<string> | undefined = first;
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				try {
					const next = pending ?? (await chunks.next());
					pending = undefined;
					if (next.done) controller.close();
					else controller.enqueue(encoder.encode(next.value));
				} catch (e) {
					ctx.log.warn(
						`La exportación se cortó: ${e instanceof Error ? e.message : String(e)}`,
					);
					controller.error(e);
				}
			},
			// A client that goes away stops the reading of pages.
			async cancel() {
				await chunks.return(undefined);
			},
		});
		return c.body(body, 200, {
			"Content-Type": CONTENT_TYPES[format],
			"Content-Disposition": `attachment; filename="${fileName}"`,
			"Cache-Control": "no-store",
		});
	}

	for (const format of ["json", "csv"] as const) {
		routes.get(`/workspaces/:ws/export.${format}`, async (c) => {
			const actor = requireActor(c.var.actor);
			const ref = c.req.param("ws");
			return download(
				c,
				format,
				format === "json"
					? exportWorkspaceJson(ctx, actor, ref)
					: exportTasksCsv(ctx, actor, { workspaceId: ref }),
				async () => (await resolveWorkspace(ctx.db, ref)).slug,
			);
		});

		routes.get(`/projects/:id/export.${format}`, async (c) => {
			const actor = requireActor(c.var.actor);
			const id = c.req.param("id");
			return download(
				c,
				format,
				format === "json"
					? exportProjectJson(ctx, actor, id)
					: exportTasksCsv(ctx, actor, { projectId: id }),
				async () => (await loadProjectFor(ctx, actor, id, "project.read")).key,
			);
		});
	}

	return routes;
}
