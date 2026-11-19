import { z } from "zod";
import { MeUserDTO } from "./user";
import { WorkspaceDTO } from "./workspace";

/** A person as the instance admin sees them: never their notification preferences. */
export const AdminUserDTO = MeUserDTO.omit({ notifyPrefs: true }).extend({
	createdAt: z.number(),
	lastSeenAt: z.number().nullable(),
	workspaceCount: z.number(),
});
export type AdminUserDTO = z.infer<typeof AdminUserDTO>;

export const AdminWorkspaceDTO = z.object({
	workspace: WorkspaceDTO,
	memberCount: z.number(),
	activeAdminCount: z.number(),
	projectCount: z.number(),
});
export type AdminWorkspaceDTO = z.infer<typeof AdminWorkspaceDTO>;

export const SetInstanceAdminInput = z.object({ isInstanceAdmin: z.boolean() });
export type SetInstanceAdminInput = z.infer<typeof SetInstanceAdminInput>;
