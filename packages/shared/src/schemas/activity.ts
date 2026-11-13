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
] as const;
export const TaskEventKind = z.enum(TASK_EVENT_KINDS);
export type TaskEventKind = z.infer<typeof TaskEventKind>;

export const ActorVia = z.enum(["web", "api", "mcp", "system"]);
export type ActorVia = z.infer<typeof ActorVia>;

/** `label_removed` data is always `{ labelId, name }` so history reads well after the label is deleted. */
export const TaskEventDTO = z.object({
	id: z.string(),
	taskId: z.string(),
	actorId: z.string().nullable(),
	via: ActorVia,
	clientName: z.string().nullable(),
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
