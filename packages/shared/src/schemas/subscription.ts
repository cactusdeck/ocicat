import { z } from "zod";

/** What a person can follow: a task (comments and status) or a project (created and status of all its tasks). */
export const SubscriptionTarget = z.object({
	type: z.enum(["task", "project"]),
	id: z.string().min(1).max(100),
});
export type SubscriptionTarget = z.infer<typeof SubscriptionTarget>;

/** `muted` exists only for tasks: unfollowing a project removes the row (`none`). */
export const SubscriptionState = z.enum(["following", "muted", "none"]);
export type SubscriptionState = z.infer<typeof SubscriptionState>;

/** The answer of PUT/DELETE `/tasks/:id/subscription` and `/projects/:id/subscription`. */
export const SubscriptionDTO = z.object({ state: SubscriptionState });
export type SubscriptionDTO = z.infer<typeof SubscriptionDTO>;
