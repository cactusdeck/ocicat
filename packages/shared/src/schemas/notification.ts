import { z } from "zod";
import { NOTIFICATION_KINDS } from "../realtimeLimits";
import { ProjectBriefDTO } from "./project";

export const NotificationKind = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof NotificationKind>;

export const NotificationDTO = z.object({
	id: z.string(),
	kind: NotificationKind,
	workspaceId: z.string(),
	/** null = the task is no longer visible to this person (or was deleted). */
	task: z
		.object({
			id: z.string(),
			ref: z.string(),
			title: z.string(),
			/** The category of the task's status now ("done"/"canceled"), else null: it tells "closed" from "canceled". */
			statusCategory: z.enum(["done", "canceled"]).nullable(),
			project: ProjectBriefDTO,
		})
		.nullable(),
	actor: z
		.object({
			id: z.string(),
			name: z.string(),
			avatarUrl: z.string().nullable(),
		})
		.nullable(),
	commentId: z.string().nullable(),
	createdAt: z.number(),
	readAt: z.number().nullable(),
});
export type NotificationDTO = z.infer<typeof NotificationDTO>;

// Query strings arrive as text: "1"/"true" and "0"/"false".
const QueryBoolean = z.preprocess((v) => {
	if (v === "1" || v === "true") return true;
	if (v === "0" || v === "false") return false;
	return v;
}, z.boolean());

export const ListNotificationsQuery = z.object({
	unread: QueryBoolean.optional(),
	cursor: z.string().max(500).optional(),
	limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type ListNotificationsQuery = z.infer<typeof ListNotificationsQuery>;

export const NotificationPageDTO = z.object({
	items: z.array(NotificationDTO),
	unread: z.number().int().nonnegative(),
	nextCursor: z.string().nullable(),
});
export type NotificationPageDTO = z.infer<typeof NotificationPageDTO>;

export const MarkNotificationsInput = z.union([
	z.strictObject({ ids: z.array(z.string().min(1)).min(1).max(100) }),
	z.strictObject({ all: z.literal(true) }),
]);
export type MarkNotificationsInput = z.infer<typeof MarkNotificationsInput>;
