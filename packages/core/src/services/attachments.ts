import {
	ATTACHMENT_MAX_BYTES,
	ATTACHMENTS_MAX_PER_TASK,
	type AttachmentDTO,
	INLINE_IMAGE_TYPES,
	PulsoError,
	sniffImageType,
} from "@cactusdeck/pulso-shared";
import { count, eq } from "drizzle-orm";
import type { Actor, ByteStream, Ctx } from "../ctx";
import { attachments } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { recordEvents } from "./events";
import { toAttachmentDTO } from "./mappers";
import { announce, announceTaskIds, taskEvent } from "./realtime";
import { loadTaskFor } from "./taskReads";

type AttachmentRow = typeof attachments.$inferSelect;

const attachmentNotFound = () =>
	new PulsoError("not_found", "No encontramos ese adjunto");

const TYPE_SHAPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
const MAX_NAME = 255;

const OCTET = "application/octet-stream";

/**
 * The type to store. A claim of one of the inline image types holds only when
 * the bytes prove it; nothing is ever upgraded from what the client said.
 */
function cleanContentType(raw: string, data: Uint8Array): string {
	const type = (raw.split(";")[0] ?? "").trim().toLowerCase();
	if (!TYPE_SHAPE.test(type)) return OCTET;
	if ((INLINE_IMAGE_TYPES as readonly string[]).includes(type))
		return sniffImageType(data) === type ? type : OCTET;
	return type;
}

/** No path separators or control characters, at most 255 characters, never empty. */
function cleanName(raw: string): string {
	const name = raw
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[/\\\u0000-\u001f\u007f-\u009f]/g, "")
		// Bidirectional controls would disguise "photo\u202Egpj.exe" as an image.
		.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
		.trim();
	return Array.from(name).slice(0, MAX_NAME).join("") || "archivo";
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
		if (e instanceof PulsoError && e.code === "not_found")
			throw attachmentNotFound();
		throw e;
	}
	return row;
}

/** A failed cleanup only orphans a file: say so, never replace the real error. */
function warnOrphan(ctx: Ctx, key: string, e: unknown) {
	ctx.log.warn(
		`[pulso] could not remove stored file ${key}: ${e instanceof Error ? e.message : String(e)}`,
	);
}

const tooManyAttachments = () =>
	new PulsoError(
		"validation",
		`Una tarea admite como máximo ${ATTACHMENTS_MAX_PER_TASK} adjuntos`,
		{ field: "file", limit: ATTACHMENTS_MAX_PER_TASK },
	);

/** Throws unless `actor` may attach to the task (not_found if they cannot see it). */
export async function assertCanAttach(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
): Promise<void> {
	await loadTaskFor(ctx, actor, taskId, "project.write", ctx.db);
	// Checked before the body is read; `addAttachment` checks it again inside
	// the transaction that writes.
	const [{ n } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(attachments)
		.where(eq(attachments.taskId, taskId));
	if (n >= ATTACHMENTS_MAX_PER_TASK) throw tooManyAttachments();
}

/**
 * Stores `data` for a task. The bytes go to the file store first (never inside
 * a transaction); the row and the history event follow in one transaction, and
 * the file is removed again if that transaction fails.
 */
export async function addAttachment(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	meta: { name: string; contentType: string },
	data: Uint8Array,
): Promise<AttachmentDTO> {
	// Permission first: nothing is stored for someone who may not write here.
	await assertCanAttach(ctx, actor, taskId);
	if (data.byteLength === 0)
		throw new PulsoError("validation", "El archivo está vacío", {
			field: "file",
		});
	if (data.byteLength > ATTACHMENT_MAX_BYTES)
		throw new PulsoError("validation", "El archivo supera el máximo de 25 MB", {
			field: "file",
			max: ATTACHMENT_MAX_BYTES,
		});
	const name = cleanName(meta.name);
	const row = {
		id: ctx.newId(),
		taskId,
		uploadedBy: actor.kind === "user" ? actor.userId : null,
		name,
		contentType: cleanContentType(meta.contentType, data),
		size: data.byteLength,
		storageKey: ctx.newId(),
		createdAt: ctx.now(),
	} satisfies typeof attachments.$inferInsert;

	await ctx.files.put(row.storageKey, data);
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
