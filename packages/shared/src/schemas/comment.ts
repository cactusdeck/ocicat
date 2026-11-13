import { z } from "zod";
import { trimmed } from "./common";

export const REACTIONS = [
	"+1",
	"-1",
	"laugh",
	"hooray",
	"confused",
	"heart",
	"rocket",
	"eyes",
] as const;
export const Reaction = z.enum(REACTIONS);
export type Reaction = z.infer<typeof Reaction>;
/** Same closed list, named for validating a route parameter. */
export const ReactionEmoji = Reaction;

export const CommentBody = trimmed(1, 10_000);
export const CreateCommentInput = z.object({ body: CommentBody });
export type CreateCommentInput = z.infer<typeof CreateCommentInput>;
export const UpdateCommentInput = z.object({ body: CommentBody });
export type UpdateCommentInput = z.infer<typeof UpdateCommentInput>;

export const CommentDTO = z.object({
	id: z.string(),
	taskId: z.string(),
	authorId: z.string().nullable(),
	body: z.string(),
	createdAt: z.number(),
	editedAt: z.number().nullable(),
	mentionIds: z.array(z.string()),
	reactions: z.array(
		z.object({ reaction: Reaction, userIds: z.array(z.string()) }),
	),
});
export type CommentDTO = z.infer<typeof CommentDTO>;
