import {
	addAttachment,
	assertCanAttach,
	deleteAttachment,
	getAttachmentContent,
} from "@cactusdeck/pulso-core";
import {
	ATTACHMENT_MAX_BYTES,
	ATTACHMENT_READ_DEADLINE_MS,
	INLINE_IMAGE_TYPES,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readBytes } from "../body";
import { errorBody } from "../errors";
import { type AppEnv, requireActor } from "../session";

const PLAIN_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Ids in URLs are plain ids; anything else cannot exist, so it is a 404 at the door. */
function plainId(raw: string, what: string): string {
	if (!PLAIN_ID.test(raw))
		throw new PulsoError("not_found", `No encontramos ${what}`);
	return raw;
}

/** RFC 5987 `filename*` value: percent-encodes everything but the attr-chars. */
const encodeFilename = (name: string) =>
	encodeURIComponent(name).replace(
		/['()*]/g,
		(ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
	);

const isInline = (type: string) =>
	(INLINE_IMAGE_TYPES as readonly string[]).includes(type);

/** Uploads whose bodies may be in memory at once, for the whole process. */
const MAX_CONCURRENT_UPLOADS = 4;

/** ASCII-only stand-in for old clients that ignore `filename*`. */
const asciiFallback = (name: string) =>
	name.replace(/[^\x20-\x7e]|["\\%]/g, "_");

export function attachmentRoutes({ ctx, limits }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	let reading = 0;

	routes.post("/tasks/:id/attachments", async (c) => {
		const actor = requireActor(c.var.actor);
		const taskId = plainId(c.req.param("id"), "esa tarea");
		// Access first: nothing is read for someone who cannot write here.
		await assertCanAttach(ctx, actor, taskId);
		if (reading >= MAX_CONCURRENT_UPLOADS)
			return c.json(
				errorBody(
					"rate_limited",
					"Hay demasiadas subidas en curso. Inténtalo de nuevo en unos segundos.",
				),
				429,
				{ "Retry-After": "2" },
			);
		if (actor.kind === "user") limits.upload.hit(actor.userId);
		reading++;
		let data: Uint8Array;
		try {
			data = await readBytes(
				c,
				ATTACHMENT_MAX_BYTES,
				ATTACHMENT_READ_DEADLINE_MS,
			);
		} finally {
			reading--;
		}
		const attachment = await addAttachment(
			ctx,
			actor,
			taskId,
			{
				name: c.req.query("name") ?? "",
				contentType: c.req.header("content-type") ?? "",
			},
			data,
		);
		return c.json(attachment, 201);
	});

	routes.get("/attachments/:id/content", async (c) => {
		const actor = requireActor(c.var.actor);
		const { attachment, body, size } = await getAttachmentContent(
			ctx,
			actor,
			plainId(c.req.param("id"), "ese adjunto"),
		);
		const inline = isInline(attachment.contentType);
		// A client that goes away cancels the stream, which closes the file.
		return c.body(body as ReadableStream<Uint8Array>, 200, {
			"Content-Type": inline
				? attachment.contentType
				: "application/octet-stream",
			"Content-Length": String(size),
			"Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiFallback(attachment.name)}"; filename*=UTF-8''${encodeFilename(attachment.name)}`,
			"Cross-Origin-Resource-Policy": "same-origin",
			"Content-Security-Policy": "sandbox; default-src 'none'",
		});
	});

	routes.delete("/attachments/:id", async (c) => {
		const actor = requireActor(c.var.actor);
		await deleteAttachment(
			ctx,
			actor,
			plainId(c.req.param("id"), "ese adjunto"),
		);
		return c.body(null, 204);
	});

	return routes;
}
