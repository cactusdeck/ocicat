import {
	addAttachment,
	deleteAttachment,
	getAttachmentContent,
} from "@cactusdeck/pulso-core";
import {
	ATTACHMENT_MAX_BYTES,
	INLINE_IMAGE_TYPES,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { readBytes } from "../body";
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

export function attachmentRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/tasks/:id/attachments", async (c) => {
		const actor = requireActor(c.var.actor);
		const taskId = plainId(c.req.param("id"), "esa tarea");
		const data = await readBytes(c, ATTACHMENT_MAX_BYTES);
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
		const { attachment, data } = await getAttachmentContent(
			ctx,
			actor,
			plainId(c.req.param("id"), "ese adjunto"),
		);
		const inline = isInline(attachment.contentType);
		return c.body(data as Uint8Array<ArrayBuffer>, 200, {
			"Content-Type": inline
				? attachment.contentType
				: "application/octet-stream",
			"Content-Length": String(data.byteLength),
			"Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeFilename(attachment.name)}`,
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
