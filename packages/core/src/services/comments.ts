import {
	type CommentDTO,
	type CreateCommentInput,
	CreateCommentInput as CreateCommentInputSchema,
	extractMentionIds,
	MAX_MENTIONS_PER_COMMENT,
	PulsoError,
	REACTIONS,
	type Reaction,
	ReactionEmoji,
	type UpdateCommentInput,
	UpdateCommentInput as UpdateCommentInputSchema,
} from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { commentMentions, commentReactions, comments } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { can } from "../policy";
import { newOrderedId, recordEvents } from "./events";
import { notifyComment } from "./notifications";
import { type ProjectRow, projectResource } from "./projects";
import { announce, commentsEvent } from "./realtime";
import { autoFollow } from "./subscriptions";
import { loadTaskFor } from "./taskReads";
import { parseInput } from "./validate";

export type CommentRow = typeof comments.$inferSelect;

const commentNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese comentario",
		en: "We could not find that comment",
	});

const chunked = <T>(items: T[], size = 500): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

/** DTOs for comment rows, in the order given: two reads however many rows. */
export async function toCommentDTOs(
	db: DbOrTx,
	rows: CommentRow[],
): Promise<CommentDTO[]> {
	const mentions = new Map<string, Set<string>>();
	const reactions = new Map<string, Map<string, string[]>>();
	for (const part of chunked(rows.map((r) => r.id))) {
		const m = await db
			.select()
			.from(commentMentions)
			.where(inArray(commentMentions.commentId, part));
		for (const r of m) {
			const set = mentions.get(r.commentId) ?? new Set<string>();
			set.add(r.userId);
			mentions.set(r.commentId, set);
		}
		const x = await db
			.select()
			.from(commentReactions)
			.where(inArray(commentReactions.commentId, part))
			.orderBy(asc(commentReactions.createdAt), asc(commentReactions.userId));
		for (const r of x) {
			const byReaction =
				reactions.get(r.commentId) ?? new Map<string, string[]>();
			byReaction.set(r.reaction, [
				...(byReaction.get(r.reaction) ?? []),
				r.userId,
			]);
			reactions.set(r.commentId, byReaction);
		}
	}
	return rows.map((row) => {
		const stored = mentions.get(row.id) ?? new Set<string>();
		const byReaction = reactions.get(row.id);
		return {
			id: row.id,
			taskId: row.taskId,
			authorId: row.authorId,
			body: row.body,
			createdAt: row.createdAt,
			editedAt: row.editedAt,
			// Body order, so the answer is the same on every read.
			mentionIds: extractMentionIds(row.body).filter((id) => stored.has(id)),
			reactions: REACTIONS.flatMap((reaction) => {
				const userIds = byReaction?.get(reaction);
				return userIds ? [{ reaction, userIds }] : [];
			}),
		};
	});
}

/** Everyone mentioned must be able to read the project; says which ids cannot. */
async function assertMentionable(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	ids: string[],
) {
	const invalid: string[] = [];
	for (const userId of ids) {
		const ok = await can(
			ctx,
			{ kind: "user", userId, via: "web" },
			"project.read",
			projectResource(project),
			db,
		);
		if (!ok) invalid.push(userId);
	}
	if (invalid.length > 0)
		throw new PulsoError(
			"validation",
			{
				es: "Solo puedes mencionar a personas con acceso a este proyecto",
				en: "You can only mention people with access to this project",
			},
			{ field: "body", invalidMentions: invalid },
		);
}

function assertFewMentions(ids: string[]) {
	if (ids.length > MAX_MENTIONS_PER_COMMENT)
		throw new PulsoError(
			"validation",
			{
				es: `Un comentario admite como máximo ${MAX_MENTIONS_PER_COMMENT} menciones distintas`,
				en: `A comment can have at most ${MAX_MENTIONS_PER_COMMENT} different mentions`,
			},
			{ field: "body", limit: MAX_MENTIONS_PER_COMMENT },
		);
}

/** Makes the stored mentions equal `ids`, touching only the rows that differ. */
async function writeMentions(
	tx: Tx,
	commentId: string,
	ids: string[],
	stored: ReadonlySet<string> = new Set(),
) {
	const wanted = new Set(ids);
	const removed = [...stored].filter((id) => !wanted.has(id));
	if (removed.length > 0)
		await tx
			.delete(commentMentions)
			.where(
				and(
					eq(commentMentions.commentId, commentId),
					inArray(commentMentions.userId, removed),
				),
			);
	const added = ids.filter((id) => !stored.has(id));
	if (added.length > 0)
		await tx
			.insert(commentMentions)
			.values(added.map((userId) => ({ commentId, userId })));
}

export async function createComment(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	input: CreateCommentInput,
): Promise<CommentDTO> {
	const data = parseInput(CreateCommentInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.comment",
			tx,
		);
		const mentionIds = extractMentionIds(data.body);
		assertFewMentions(mentionIds);
		await assertMentionable(ctx, tx, project, mentionIds);
		const row = {
			id: newOrderedId(ctx),
			taskId: task.id,
			authorId: actor.kind === "user" ? actor.userId : null,
			body: data.body,
			createdAt: ctx.now(),
			editedAt: null,
		} satisfies typeof comments.$inferInsert;
		await tx.insert(comments).values(row);
		await writeMentions(tx, row.id, mentionIds);
		// Attribution (token, client, session) and the handle undo needs; never the text.
		await recordEvents(ctx, tx, actor, task.id, [
			{ kind: "comment_added", data: { commentId: row.id } },
		]);
		await notifyComment(
			ctx,
			tx,
			actor,
			task,
			project,
			row.id,
			mentionIds,
			true,
		);
		await autoFollow(ctx, tx, [row.authorId, ...mentionIds], task.id);
		announce(tx, commentsEvent(task, project, actor, ctx));
		const [dto] = await toCommentDTOs(tx, [row]);
		if (!dto) throw commentNotFound();
		return dto;
	});
}

/** Loads a comment through the door of its task; unseen ones are `not_found`. */
async function loadCommentFor(
	ctx: Ctx,
	actor: Actor,
	commentId: string,
	tx: Tx,
) {
	const [comment] = await tx
		.select()
		.from(comments)
		.where(eq(comments.id, commentId))
		.limit(1);
	if (!comment) throw commentNotFound();
	try {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			comment.taskId,
			"project.comment",
			tx,
		);
		return { comment, task, project };
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw commentNotFound();
		throw e;
	}
}

export async function updateComment(
	ctx: Ctx,
	actor: Actor,
	commentId: string,
	input: UpdateCommentInput,
): Promise<CommentDTO> {
	const data = parseInput(UpdateCommentInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { comment, task, project } = await loadCommentFor(
			ctx,
			actor,
			commentId,
			tx,
		);
		if (actor.kind !== "user" || comment.authorId !== actor.userId)
			throw new PulsoError("forbidden", {
				es: "Solo quien escribió el comentario puede editarlo",
				en: "Only the author of the comment can edit it",
			});
		const mentionIds = extractMentionIds(data.body);
		assertFewMentions(mentionIds);
		// Mentions already saved stay as they were, whatever the person can see
		// now; only the ones this edit adds are checked.
		const storedRows = await tx
			.select({ userId: commentMentions.userId })
			.from(commentMentions)
			.where(eq(commentMentions.commentId, comment.id));
		const stored = new Set(storedRows.map((r) => r.userId));
		await assertMentionable(
			ctx,
			tx,
			project,
			mentionIds.filter((id) => !stored.has(id)),
		);
		const editedAt = ctx.now();
		await tx
			.update(comments)
			.set({ body: data.body, editedAt })
			.where(eq(comments.id, comment.id));
		await writeMentions(tx, comment.id, mentionIds, stored);
		const added = mentionIds.filter((id) => !stored.has(id));
		await notifyComment(
			ctx,
			tx,
			actor,
			task,
			project,
			comment.id,
			added,
			false,
		);
		await autoFollow(ctx, tx, added, task.id);
		announce(tx, commentsEvent(task, project, actor, ctx));
		const [dto] = await toCommentDTOs(tx, [
			{ ...comment, body: data.body, editedAt },
		]);
		if (!dto) throw commentNotFound();
		return dto;
	});
}

export async function deleteComment(
	ctx: Ctx,
	actor: Actor,
	commentId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const { comment, task, project } = await loadCommentFor(
			ctx,
			actor,
			commentId,
			tx,
		);
		const own = actor.kind === "user" && comment.authorId === actor.userId;
		if (
			!own &&
			!(await can(
				ctx,
				actor,
				"workspace.manage",
				{ type: "workspace", workspaceId: project.workspaceId },
				tx,
			))
		)
			throw new PulsoError("forbidden", {
				es: "Solo quien escribió el comentario o quien administra el espacio puede borrarlo",
				en: "Only the author of the comment or a workspace administrator can delete it",
			});
		// Reactions and mentions go with it (foreign keys cascade).
		await tx.delete(comments).where(eq(comments.id, comment.id));
		announce(tx, commentsEvent(task, project, actor, ctx));
	});
}

export async function setReaction(
	ctx: Ctx,
	actor: Actor,
	commentId: string,
	reaction: Reaction,
	on: boolean,
): Promise<CommentDTO> {
	const emoji = parseInput(ReactionEmoji, reaction);
	return runTx(ctx, async (tx) => {
		const { comment, task, project } = await loadCommentFor(
			ctx,
			actor,
			commentId,
			tx,
		);
		if (actor.kind !== "user")
			throw new PulsoError("forbidden", {
				es: "Solo las personas pueden reaccionar",
				en: "Only people can react",
			});
		const mine = and(
			eq(commentReactions.commentId, comment.id),
			eq(commentReactions.userId, actor.userId),
			eq(commentReactions.reaction, emoji),
		);
		if (on)
			await tx
				.insert(commentReactions)
				.values({
					commentId: comment.id,
					userId: actor.userId,
					reaction: emoji,
					createdAt: ctx.now(),
				})
				.onConflictDoNothing();
		else await tx.delete(commentReactions).where(mine);
		announce(tx, commentsEvent(task, project, actor, ctx));
		const [dto] = await toCommentDTOs(tx, [comment]);
		if (!dto) throw commentNotFound();
		return dto;
	});
}

/** The newest `limit` comments of a task (readable by the actor), oldest first. */
export async function listRecentComments(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	limit: number,
): Promise<CommentDTO[]> {
	await loadTaskFor(ctx, actor, taskId, "project.read", ctx.db);
	const rows = await ctx.db
		.select()
		.from(comments)
		.where(eq(comments.taskId, taskId))
		.orderBy(desc(comments.createdAt), desc(comments.id))
		.limit(Math.min(Math.max(Math.trunc(limit) || 1, 1), 50));
	return toCommentDTOs(ctx.db, rows.reverse());
}
