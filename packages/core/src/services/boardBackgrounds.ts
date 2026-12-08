import {
	BOARD_BACKGROUND_MAX_BYTES,
	BOARD_BACKGROUND_READ_DEADLINE_MS,
	BOARD_BACKGROUND_TYPES,
	type ProjectBackground,
	type ProjectDetailDTO,
	PulsoError,
	sniffImageType,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Actor, ByteStream, Ctx } from "../ctx";
import { boardBackgrounds, projects } from "../db/schema";
import { runTx } from "../db/tx";
import { recordAdminEvent } from "./adminEvents";
import { loadProjectFor, removeFile, toProjectDetail } from "./projects";
import { announce, projectEvent } from "./realtime";

const notAnImage = () =>
	new PulsoError(
		"validation",
		{
			es: "El fondo debe ser una imagen PNG, JPEG o WebP",
			en: "The background must be a PNG, JPEG or WebP image",
		},
		{
			field: "file",
			valid: [...BOARD_BACKGROUND_TYPES],
		},
	);

/**
 * Sets the image behind a project's board (`project.manage`). `meta` is only
 * what the client claimed: the type comes from the first bytes. The body goes
 * to the file store as it arrives; the row and the project setting follow in
 * one transaction, the new file is removed if that fails, and the replaced
 * file is removed only after it commits.
 */
export async function setBoardBackgroundImage(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	_meta: { name?: string; contentType?: string },
	body: ByteStream,
): Promise<ProjectDetailDTO> {
	// Permission first: nothing is read for someone who may not manage this.
	try {
		await loadProjectFor(ctx, actor, projectId, "project.manage");
	} catch (e) {
		await body.cancel().catch(() => {});
		throw e;
	}
	const storageKey = ctx.newId();
	// Too large, too slow, empty or a full disk: the store has kept nothing.
	const { size, head } = await ctx.files.putStream(storageKey, body, {
		maxBytes: BOARD_BACKGROUND_MAX_BYTES,
		deadlineMs: BOARD_BACKGROUND_READ_DEADLINE_MS,
	});
	const contentType = sniffImageType(head);
	if (
		contentType === null ||
		!(BOARD_BACKGROUND_TYPES as readonly string[]).includes(contentType)
	) {
		await removeFile(ctx, storageKey);
		throw notAnImage();
	}

	let replaced: string | null = null;
	try {
		const detail = await runTx(ctx, async (tx) => {
			// The project may have been archived or the access withdrawn meanwhile.
			const project = await loadProjectFor(
				ctx,
				actor,
				projectId,
				"project.manage",
				tx,
			);
			const [old] = await tx
				.delete(boardBackgrounds)
				.where(eq(boardBackgrounds.projectId, projectId))
				.returning({ key: boardBackgrounds.storageKey });
			replaced = old?.key ?? null;
			await tx.insert(boardBackgrounds).values({
				projectId,
				storageKey,
				contentType,
				size,
				createdBy: actor.kind === "user" ? actor.userId : null,
				createdAt: ctx.now(),
			});
			const background = JSON.stringify({
				kind: "image",
				imageId: storageKey,
			} satisfies ProjectBackground);
			await tx
				.update(projects)
				.set({ background })
				.where(eq(projects.id, projectId));
			announce(tx, projectEvent("updated", project, actor, ctx));
			await recordAdminEvent(ctx, tx, actor, {
				kind: "project.updated",
				workspaceId: project.workspaceId,
				projectId: project.id,
				targetId: project.id,
				data: { fields: "background" },
			});

			return toProjectDetail(ctx, tx, { ...project, background }, actor);
		});
		if (replaced !== null) await removeFile(ctx, replaced);
		return detail;
	} catch (e) {
		// The original error matters more than a failed cleanup.
		await removeFile(ctx, storageKey);
		throw e;
	}
}

/** Removes the background, colour or image (`project.manage`); the image's file goes after the commit. */
export async function clearBoardBackground(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<ProjectDetailDTO> {
	let removed: string | null = null;
	const detail = await runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
			tx,
		);
		const [old] = await tx
			.delete(boardBackgrounds)
			.where(eq(boardBackgrounds.projectId, projectId))
			.returning({ key: boardBackgrounds.storageKey });
		removed = old?.key ?? null;
		if (project.background !== null) {
			await tx
				.update(projects)
				.set({ background: null })
				.where(eq(projects.id, projectId));
			announce(tx, projectEvent("updated", project, actor, ctx));
			await recordAdminEvent(ctx, tx, actor, {
				kind: "project.updated",
				workspaceId: project.workspaceId,
				projectId: project.id,
				targetId: project.id,
				data: { fields: "background" },
			});
		}
		return toProjectDetail(ctx, tx, { ...project, background: null }, actor);
	});
	if (removed !== null) await removeFile(ctx, removed);
	return detail;
}

/**
 * The image behind a board, for whoever can read the project (`project.read`,
 * the same `not_found` for a stranger as for a project that does not exist).
 * The etag follows the image id, which changes with every upload.
 */
export async function getBoardBackground(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<{
	body: ByteStream;
	size: number;
	contentType: string;
	etag: string;
}> {
	await loadProjectFor(ctx, actor, projectId, "project.read");
	const [row] = await ctx.db
		.select()
		.from(boardBackgrounds)
		.where(eq(boardBackgrounds.projectId, projectId))
		.limit(1);
	const found = row ? await ctx.files.stream(row.storageKey) : null;
	if (!row || !found)
		throw new PulsoError("not_found", {
			es: "Este proyecto no tiene imagen de fondo",
			en: "This project has no background image",
		});
	return {
		body: found.body,
		size: found.size,
		contentType: row.contentType,
		etag: `"${row.storageKey}"`,
	};
}
