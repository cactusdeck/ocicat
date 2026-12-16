import {
	ATTACHMENT_MAX_BYTES,
	ATTACHMENT_READ_DEADLINE_MS,
	ATTACHMENTS_MAX_PER_TASK,
	type AttachmentDTO,
	INLINE_IMAGE_TYPES,
	OcicatError,
	sniffImageType,
} from "@ocicat/shared";
import { count, eq } from "drizzle-orm";
import type { Actor, ByteStream, Ctx } from "../ctx";
import { attachments } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { recordEvents } from "./events";
import { mailLocale } from "./mail";
import { toAttachmentDTO } from "./mappers";
import { announce, announceTaskIds, taskEvent } from "./realtime";
import { loadTaskFor } from "./taskReads";
import { requireUser } from "./users";

type AttachmentRow = typeof attachments.$inferSelect;

const attachmentNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos ese adjunto",
		en: "We could not find that attachment",
	});

const TYPE_SHAPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
const MAX_NAME = 255;

const OCTET = "application/octet-stream";

/**
 * The type to store. A claim of one of the inline image types holds only when
 * the first bytes (`head`) prove it; nothing is ever upgraded from what the
 * client said.
 */
function cleanContentType(raw: string, head: Uint8Array): string {
	const type = (raw.split(";")[0] ?? "").trim().toLowerCase();
	if (!TYPE_SHAPE.test(type)) return OCTET;
	if ((INLINE_IMAGE_TYPES as readonly string[]).includes(type))
		return sniffImageType(head) === type ? type : OCTET;
	return type;
}

/** `data` as a one-chunk `ByteStream`, for callers that already hold the bytes. */
function bytesBody(data: Uint8Array): ByteStream {
	let done = data.byteLength === 0;
	const finish = async () => {
		done = true;
	};
	return {
		getReader: () => ({
			read: async () => {
				if (done) return { done: true };
				done = true;
				return { done: false, value: data };
			},
			cancel: finish,
			releaseLock() {},
		}),
		cancel: finish,
	};
}

/** What a file with no usable name is called, in the uploader's language. */
const NO_NAME = { es: "archivo", en: "file" };

/** No path separators or control characters, at most 255 characters; may be empty. */
function cleanName(raw: string): string {
	const name = raw
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[/\\\u0000-\u001f\u007f-\u009f]/g, "")
		// Bidirectional controls would disguise "photo\u202Egpj.exe" as an image.
		.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
		.trim();
	return Array.from(name).slice(0, MAX_NAME).join("");
}

async function uploaderLocale(ctx: Ctx, actor: Actor) {
	return mailLocale(
		actor.kind === "user" ? (await requireUser(ctx.db, actor)).locale : null,
	);
}

/** Loads an attachment through the door of its task; unseen ones are `not_found`. */
async function loadAttachmentFor(
	ctx: Ctx,
	actor: Actor,
	attachmentId: string,
	action: "project.read" | "project.write",
	db: DbOrTx,
): Promise<AttachmentRow> {
	const [row] = await db
		.select()
		.from(attachments)
		.where(eq(attachments.id, attachmentId))
		.limit(1);
	if (!row) throw attachmentNotFound();
	try {
		await loadTaskFor(ctx, actor, row.taskId, action, db);
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw attachmentNotFound();
		throw e;
	}
	return row;
}

/** A failed cleanup only orphans a file: say so, never replace the real error. */
function warnOrphan(ctx: Ctx, key: string, e: unknown) {
	ctx.log.warn(
		`[ocicat] could not remove stored file ${key}: ${e instanceof Error ? e.message : String(e)}`,
	);
}

const tooManyAttachments = () =>
	new OcicatError(
		"validation",
		{
			es: `Una tarea admite como máximo ${ATTACHMENTS_MAX_PER_TASK} adjuntos`,
			en: `A task can have at most ${ATTACHMENTS_MAX_PER_TASK} attachments`,
		},
		{ field: "file", limit: ATTACHMENTS_MAX_PER_TASK },
	);

/**
 * Throws unless `actor` may attach to the task (not_found if they cannot see
 * it); says the task's workspace.
 */
export async function assertCanAttach(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
): Promise<{ workspaceId: string }> {
	const { project } = await loadTaskFor(
		ctx,
		actor,
		taskId,
		"project.write",
		ctx.db,
	);
	// Checked before the body is read; `addAttachmentStream` checks it again
	// inside the transaction that writes.
	const [{ n } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(attachments)
		.where(eq(attachments.taskId, taskId));
	if (n >= ATTACHMENTS_MAX_PER_TASK) throw tooManyAttachments();
	return { workspaceId: project.workspaceId };
}

/**
 * Stores a body that is still arriving for a task. Nothing is read for someone
 * who may not attach. The bytes go to the file store as they arrive (never
 * inside a transaction, never whole in memory); the row and the history event
 * follow in one transaction, and the file is removed again if that fails.
 */
export async function addAttachmentStream(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	meta: { name: string; contentType: string },
	body: ByteStream,
): Promise<AttachmentDTO> {
	// Permission first: nothing is read or stored for someone who may not write here.
	try {
		await assertCanAttach(ctx, actor, taskId);
	} catch (e) {
		await body.cancel().catch(() => {});
		throw e;
	}
	const storageKey = ctx.newId();
	// Too large, too slow, empty or a full disk: the store has kept nothing.
	const { size, head } = await ctx.files.putStream(storageKey, body, {
		maxBytes: ATTACHMENT_MAX_BYTES,
		deadlineMs: ATTACHMENT_READ_DEADLINE_MS,
	});
	const name =
		cleanName(meta.name) || NO_NAME[await uploaderLocale(ctx, actor)];
	const row = {
		id: ctx.newId(),
		taskId,
		uploadedBy: actor.kind === "user" ? actor.userId : null,
		name,
		contentType: cleanContentType(meta.contentType, head),
		size,
		storageKey,
		createdAt: ctx.now(),
	} satisfies typeof attachments.$inferInsert;

	try {
		return await runTx(ctx, async (tx) => {
			// The task may have been deleted or the access withdrawn meanwhile.
			const { task, project } = await loadTaskFor(
				ctx,
				actor,
				taskId,
				"project.write",
				tx,
			);
			const [{ n } = { n: 0 }] = await tx
				.select({ n: count() })
				.from(attachments)
				.where(eq(attachments.taskId, taskId));
			if (n >= ATTACHMENTS_MAX_PER_TASK) throw tooManyAttachments();
			await tx.insert(attachments).values(row);
			await recordEvents(ctx, tx, actor, taskId, [
				{ kind: "attachment_added", data: { attachmentId: row.id, name } },
			]);
			announce(tx, taskEvent("updated", task, project, actor, ctx));
			return toAttachmentDTO(row);
		});
	} catch (e) {
		// The original error matters more than a failed cleanup.
		await ctx.files
			.delete(row.storageKey)
			.catch((err) => warnOrphan(ctx, row.storageKey, err));
		throw e;
	}
}

/**
 * Stores bytes already in memory for a task (internal callers); the same rules
 * and errors as {@link addAttachmentStream}.
 */
export function addAttachment(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	meta: { name: string; contentType: string },
	data: Uint8Array,
): Promise<AttachmentDTO> {
	return addAttachmentStream(ctx, actor, taskId, meta, bytesBody(data));
}

export async function getAttachmentContent(
	ctx: Ctx,
	actor: Actor,
	attachmentId: string,
): Promise<{ attachment: AttachmentDTO; body: ByteStream; size: number }> {
	const row = await loadAttachmentFor(
		ctx,
		actor,
		attachmentId,
		"project.read",
		ctx.db,
	);
	const found = await ctx.files.stream(row.storageKey);
	if (!found) throw attachmentNotFound();
	return { attachment: toAttachmentDTO(row), ...found };
}

export async function deleteAttachment(
	ctx: Ctx,
	actor: Actor,
	attachmentId: string,
): Promise<void> {
	const row = await runTx(ctx, async (tx) => {
		const found = await loadAttachmentFor(
			ctx,
			actor,
			attachmentId,
			"project.write",
			tx,
		);
		await tx.delete(attachments).where(eq(attachments.id, found.id));
		await recordEvents(ctx, tx, actor, found.taskId, [
			{
				kind: "attachment_removed",
				data: { attachmentId: found.id, name: found.name },
			},
		]);
		await announceTaskIds(tx, ctx, actor, [found.taskId], "updated");
		return found;
	});
	// The row is already gone; a file that cannot be removed now is only orphaned.
	await ctx.files
		.delete(row.storageKey)
		.catch((err) => warnOrphan(ctx, row.storageKey, err));
}
