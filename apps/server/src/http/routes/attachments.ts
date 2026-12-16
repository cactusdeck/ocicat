import {
	addAttachmentStream,
	assertCanAttach,
	deleteAttachment,
	getAttachmentContent,
} from "@ocicat/core";
import {
	ATTACHMENT_MAX_BYTES,
	INLINE_IMAGE_TYPES,
	OcicatError,
	type Text,
} from "@ocicat/shared";
import { Hono } from "hono";
import type { RouteDeps } from "../app";
import { type AppEnv, requireActor } from "../session";
import { uploaderOf } from "../uploadGate";

const PLAIN_ID = /^[A-Za-z0-9-]{1,64}$/;

const THAT_TASK: Text = { es: "esa tarea", en: "that task" };
const THAT_ATTACHMENT: Text = { es: "ese adjunto", en: "that attachment" };

/** Ids in URLs are plain ids; anything else cannot exist, so it is a 404 at the door. */
function plainId(raw: string, what: Text): string {
	if (!PLAIN_ID.test(raw))
		throw new OcicatError("not_found", {
			es: `No encontramos ${what.es}`,
			en: `We could not find ${what.en}`,
		});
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

/** ASCII-only stand-in for old clients that ignore `filename*`. */
const asciiFallback = (name: string) =>
	name.replace(/[^\x20-\x7e]|["\\%]/g, "_");

export function attachmentRoutes({
	ctx,
	limits,
	uploads,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.post("/tasks/:id/attachments", async (c) => {
		const actor = requireActor(c.var.actor);
		const taskId = plainId(c.req.param("id"), THAT_TASK);
		// Access first: nothing is read for someone who cannot write here.
		const { workspaceId } = await assertCanAttach(ctx, actor, taskId);
		// The body goes to the file store as it arrives, never whole in memory.
		const attachment = await uploads.stream(
			c,
			{ userId: uploaderOf(actor), workspaceId },
			ATTACHMENT_MAX_BYTES,
			(body) =>
				addAttachmentStream(
					ctx,
					actor,
					taskId,
					{
						name: c.req.query("name") ?? "",
						contentType: c.req.header("content-type") ?? "",
					},
					body,
				),
			() => {
				if (actor.kind === "user") limits.upload.hit(actor.userId);
			},
		);
		if (attachment instanceof Response) return attachment;
		return c.json(attachment, 201);
	});

	routes.get("/attachments/:id/content", async (c) => {
		const actor = requireActor(c.var.actor);
		const { attachment, body, size } = await getAttachmentContent(
			ctx,
			actor,
			plainId(c.req.param("id"), THAT_ATTACHMENT),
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
			plainId(c.req.param("id"), THAT_ATTACHMENT),
		);
		return c.body(null, 204);
	});

	return routes;
}
