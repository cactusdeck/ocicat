import {
	type ActivityItemDTO,
	type ActivityPageDTO,
	OcicatError,
} from "@ocicat/shared";
import { and, desc, eq, inArray, lt, notInArray, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { comments, taskEvents } from "../db/schema";
import { toCommentDTOs } from "./comments";
import { fromBase64Url, toBase64Url } from "./cursor";
import { toTaskEventDTO } from "./events";
import { canSeeMilestones } from "./milestoneAccess";
import { loadTaskFor } from "./taskReads";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const invalidCursor = () =>
	new OcicatError(
		"validation",
		{ es: "El cursor no es válido", en: "The cursor is not valid" },
		{ field: "cursor" },
	);

function decodeCursor(cursor: string): { t: number; id: string } {
	try {
		const parsed: unknown = JSON.parse(fromBase64Url(cursor));
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			typeof (parsed as { t?: unknown }).t === "number" &&
			typeof (parsed as { id?: unknown }).id === "string"
		)
			return parsed as { t: number; id: string };
	} catch {
		// falls through to the validation error
	}
	throw invalidCursor();
}

/** Newest first: later instant, then later id (ids sort in write order). */
const newerFirst = (
	a: { createdAt: number; id: string },
	b: { createdAt: number; id: string },
) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/**
 * Comments and history of a task as one timeline. Reads `limit + 1` rows of
 * each table before the cursor, merges them and cuts at `limit`. `type`
 * narrows it to one table; the cursor works the same way.
 */
export async function listActivity(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	opts: { cursor?: string; limit?: number; type?: "comment" | "event" } = {},
): Promise<ActivityPageDTO> {
	const { task, project } = await loadTaskFor(
		ctx,
		actor,
		taskId,
		"project.read",
		ctx.db,
	);
	const limit = Math.min(
		Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1),
		MAX_LIMIT,
	);
	const cursor = opts.cursor === undefined ? null : decodeCursor(opts.cursor);
	// The comment is in the timeline already; its event only attributes it.
	// Whoever does not see milestones (guests) does not see their history either.
	const hidden = (await canSeeMilestones(ctx, actor, project.workspaceId))
		? ["comment_added", "comment_removed"]
		: ["comment_added", "comment_removed", "milestone"];
	const eventWhere = and(
		eq(taskEvents.taskId, task.id),
		notInArray(taskEvents.kind, hidden),
		cursor
			? or(
					lt(taskEvents.createdAt, cursor.t),
					and(eq(taskEvents.createdAt, cursor.t), lt(taskEvents.id, cursor.id)),
				)
			: undefined,
	);
	const commentWhere = and(
		eq(comments.taskId, task.id),
		cursor
			? or(
					lt(comments.createdAt, cursor.t),
					and(eq(comments.createdAt, cursor.t), lt(comments.id, cursor.id)),
				)
			: undefined,
	);
	const [eventRows, commentRows] = await Promise.all([
		opts.type === "comment"
			? []
			: ctx.db
					.select()
					.from(taskEvents)
					.where(eventWhere)
					.orderBy(desc(taskEvents.createdAt), desc(taskEvents.id))
					.limit(limit + 1),
		opts.type === "event"
			? []
			: ctx.db
					.select()
					.from(comments)
					.where(commentWhere)
					.orderBy(desc(comments.createdAt), desc(comments.id))
					.limit(limit + 1),
	]);
	const merged = [
		...eventRows.map((row) => ({ row, kind: "event" as const })),
		...commentRows.map((row) => ({ row, kind: "comment" as const })),
	].sort((a, b) => newerFirst(a.row, b.row));
	const page = merged.slice(0, limit);
	const dtos = new Map(
		(
			await toCommentDTOs(
				ctx.db,
				page.flatMap((m) => (m.kind === "comment" ? [m.row] : [])),
			)
		).map((c) => [c.id, c]),
	);
	// When an event was undone: the instant of the event that undid it.
	const undoers = page.flatMap((m) =>
		m.kind === "event" && m.row.undoneBy ? [m.row.undoneBy] : [],
	);
	const undoneAt = new Map(
		undoers.length === 0
			? []
			: (
					await ctx.db
						.select({ id: taskEvents.id, at: taskEvents.createdAt })
						.from(taskEvents)
						.where(inArray(taskEvents.id, undoers))
				).map((u) => [u.id, u.at] as const),
	);
	const items: ActivityItemDTO[] = [];
	for (const m of page) {
		if (m.kind === "event") {
			const event = toTaskEventDTO(m.row);
			const at = m.row.undoneBy ? undoneAt.get(m.row.undoneBy) : undefined;
			if (at !== undefined) event.undoneAt = at;
			items.push({ type: "event", event });
		} else {
			const comment = dtos.get(m.row.id);
			if (comment) items.push({ type: "comment", comment });
		}
	}
	const last = page.at(-1);
	return {
		items,
		nextCursor:
			merged.length > limit && last
				? toBase64Url(
						JSON.stringify({ t: last.row.createdAt, id: last.row.id }),
					)
				: null,
	};
}
