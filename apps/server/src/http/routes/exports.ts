import {
	type Actor,
	appNameOf,
	exportProjectJson,
	exportTasksCsv,
	exportWorkspaceJson,
	loadProjectFor,
	resolveWorkspace,
} from "@cactusdeck/pulso-core";
import {
	exportFileName,
	PulsoError,
	thrownMessage,
} from "@cactusdeck/pulso-shared";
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
 * Downloads one person may have open at once. Each one holds a page of tasks
 * while its reader takes it, so the cap keeps a slow or hostile reader from
 * breaking the server's memory budget.
 */
export const EXPORTS_PER_PERSON = 2;
/** A download open longer than this is cut: the client is left with an incomplete file. */
export const EXPORT_MAX_MS = 10 * 60_000;
/** What a refused third download suggests waiting, in seconds. */
const EXPORT_RETRY_AFTER_S = 30;

/**
 * Integraciones → Exportar and the project's "Exportar" menu: downloads that
 * stream straight from core, a chunk per page of tasks, with the reader's pace
 * (nothing is built in memory, nothing runs in the background). The workspace
 * is its admin's; a project, anyone who reads it. Browser session only: the
 * bearer allow-list keeps tokens out and core refuses them too.
 */
export function exportRoutes({
	ctx,
	config,
	exportMaxMs = EXPORT_MAX_MS,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	/** Downloads open per person (user id). */
	const open = new Map<string, number>();

	/** Takes one of the person's places, or refuses with 429; the returned function gives it back (once). */
	function takePlace(actor: Actor): () => void {
		const who = actor.kind === "user" ? actor.userId : "system";
		const held = open.get(who) ?? 0;
		if (held >= EXPORTS_PER_PERSON)
			throw new PulsoError(
				"rate_limited",
				{
					es: `Ya tienes ${EXPORTS_PER_PERSON} descargas en curso. Espera a que termine una y vuelve a intentarlo.`,
					en: `You already have ${EXPORTS_PER_PERSON} downloads in progress. Wait for one to finish and try again.`,
				},
				{ retryAfterSeconds: EXPORT_RETRY_AFTER_S },
			);
		open.set(who, held + 1);
		let given = false;
		return () => {
			if (given) return;
			given = true;
			const left = (open.get(who) ?? 1) - 1;
			if (left > 0) open.set(who, left);
			else open.delete(who);
		};
	}

	/**
	 * Takes the first chunk before answering, so a refusal (403, 404, 429) is
	 * an ordinary error response; then streams the rest as the client reads,
	 * holding one of the person's places until the download ends, is given
	 * up, or is cut for lasting longer than `exportMaxMs`.
	 */
	async function download(
		c: Context<AppEnv>,
		actor: Actor,
		format: Format,
		chunks: AsyncGenerator<string>,
		nameOf: () => Promise<string>,
	): Promise<Response> {
		const givePlace = takePlace(actor);
		let first: IteratorResult<string>;
		let fileName: string;
		try {
			first = await chunks.next();
			fileName = exportFileName(
				await nameOf(),
				todayIn(config.timeZone, ctx.now()),
				format,
				appNameOf(ctx),
			);
		} catch (e) {
			givePlace();
			await chunks.return(undefined);
			throw e;
		}
		const encoder = new TextEncoder();
		let pending: IteratorResult<string> | undefined = first;
		let ended = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		/** Stops reading pages and gives the place back (once). */
		const end = async () => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			givePlace();
			await chunks.return(undefined);
		};
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				timer = setTimeout(() => {
					if (ended) return;
					ctx.log.warn(
						"La exportación se cortó: superó el tiempo máximo de una descarga (10 minutos)",
					);
					// An error, not a close: the client sees the file is incomplete.
					controller.error(new Error("export time limit"));
					void end();
				}, exportMaxMs);
				timer.unref?.();
			},
			async pull(controller) {
				try {
					const next = pending ?? (await chunks.next());
					pending = undefined;
					if (ended) return;
					if (next.done) {
						controller.close();
						await end();
					} else controller.enqueue(encoder.encode(next.value));
				} catch (e) {
					if (ended) return;
					// A constant: the Node listener sends the message of what errors a
					// body, and `e` may be a module's (its policy runs at each recheck).
					controller.error(new Error("La exportación se cortó"));
					ctx.log.warn(`La exportación se cortó: ${thrownMessage(e)}`);
					await end();
				}
			},
			// A client that goes away stops the reading of pages.
			async cancel() {
				await end();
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
				actor,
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
				actor,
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
