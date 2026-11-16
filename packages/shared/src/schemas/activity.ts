import { z } from "zod";
import { CommentDTO } from "./comment";

export const TASK_EVENT_KINDS = [
	"created",
	"title",
	"description",
	"status",
	"priority",
	"estimate",
	"start_date",
	"due_date",
	"parent",
	"type",
	"epic",
	/** `{ from, to, carried? }`: the cycle (an id or null); `carried` when the hand-over moved it. */
	"cycle",
	/** `{ from, to }`: the milestone (an id or null). */
	"milestone",
	/** `{ fieldId, name, kind, from, to }`: a custom field value. */
	"field",
	"assignee_added",
	"assignee_removed",
	"primary_assignee",
	"label_added",
	"label_removed",
	"relation_added",
	"relation_removed",
	"attachment_added",
	"attachment_removed",
	"deleted",
	"restored",
	/** `{ commentId }`: the comment itself is the content; the event only attributes it (token, client, session) and lets undo find it. */
	"comment_added",
	/** `{ commentId, undoOf }`: written when an undo deletes a comment. */
	"comment_removed",
] as const;
export const TaskEventKind = z.enum(TASK_EVENT_KINDS);
export type TaskEventKind = z.infer<typeof TaskEventKind>;

/**
 * The history events an undo may reverse (the rest, such as attachments or
 * the events an undo itself writes, are not undoable). Core decides each
 * case; the web uses the list to show "Deshacer" only where it can apply.
 */
export const UNDOABLE_EVENT_KINDS = [
	"created",
	"title",
	"description",
	"status",
	"priority",
	"estimate",
	"start_date",
	"due_date",
	"parent",
	"type",
	"epic",
	"cycle",
	"milestone",
	"field",
	"primary_assignee",
	"assignee_added",
	"assignee_removed",
	"label_added",
	"label_removed",
	"relation_added",
	"relation_removed",
	"comment_added",
] as const satisfies readonly TaskEventKind[];

/** Most changes one "undo the whole session" takes; a longer run is undone event by event. */
export const UNDO_SESSION_MAX = 500;

export const ActorVia = z.enum(["web", "api", "mcp", "system"]);
export type ActorVia = z.infer<typeof ActorVia>;

/**
 * `status` data is `{ from, to, fromName, toName }`: the names are copied when
 * the event is written, so history keeps reading after a status is renamed or
 * deleted.
 */
export const StatusEventData = z.object({
	from: z.string(),
	to: z.string(),
	fromName: z.string(),
	toName: z.string(),
	/** `completedAt` of the task before the change: undoing restores it. Absent in older events. */
	fromCompletedAt: z.number().nullable().optional(),
});
export type StatusEventData = z.infer<typeof StatusEventData>;

/** `label_removed` data is `{ labelId, name }` so history reads well after the label is deleted. */
export const LabelRemovedEventData = z.object({
	labelId: z.string(),
	name: z.string(),
});
export type LabelRemovedEventData = z.infer<typeof LabelRemovedEventData>;

export const TaskEventDTO = z.object({
	id: z.string(),
	taskId: z.string(),
	actorId: z.string().nullable(),
	via: ActorVia,
	clientName: z.string().nullable(),
	/** Name of the token behind an MCP or API change, copied when the event is written. */
	tokenName: z.string().nullable().optional(),
	agentSessionId: z.string().nullable().optional(),
	/** Set once the change was undone. */
	undoneAt: z.number().nullable().optional(),
	kind: TaskEventKind,
	data: z.record(z.string(), z.unknown()),
	createdAt: z.number(),
});
export type TaskEventDTO = z.infer<typeof TaskEventDTO>;

export const ActivityItemDTO = z.discriminatedUnion("type", [
	z.object({ type: z.literal("comment"), comment: CommentDTO }),
	z.object({ type: z.literal("event"), event: TaskEventDTO }),
]);
export type ActivityItemDTO = z.infer<typeof ActivityItemDTO>;

/** Newest first. */
export const ActivityPageDTO = z.object({
	items: z.array(ActivityItemDTO),
	nextCursor: z.string().nullable(),
});
export type ActivityPageDTO = z.infer<typeof ActivityPageDTO>;

export const ActivityQuery = z.object({
	cursor: z.string().optional(),
	limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;
