import { z } from "zod";
import { Role, Slug, WorkspaceName } from "./common";
import { UserDTO } from "./user";

export const CreateWorkspaceInput = z.object({
	name: WorkspaceName,
	slug: Slug.optional(),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceInput>;

export const UpdateWorkspaceInput = z.object({
	name: WorkspaceName.optional(),
	slug: Slug.optional(),
	/** Lets MCP clients delete tasks (off by default). */
	mcpAllowDelete: z.boolean().optional(),
});
export type UpdateWorkspaceInput = z.infer<typeof UpdateWorkspaceInput>;

export const UpdateMemberInput = z.object({ role: Role });
export type UpdateMemberInput = z.infer<typeof UpdateMemberInput>;

export const WorkspaceDTO = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	createdAt: z.number(),
	mcpAllowDelete: z.boolean().optional(),
	/**
	 * Only for its admins: token writes are paused here because the extension
	 * that controls them is missing (Ajustes → Agentes y MCP can resume them).
	 */
	tokenWritesPaused: z.boolean().optional(),
});
export type WorkspaceDTO = z.infer<typeof WorkspaceDTO>;

export const MemberDTO = z.object({
	user: UserDTO,
	role: Role,
	teamIds: z.array(z.string()),
	joinedAt: z.number(),
});
export type MemberDTO = z.infer<typeof MemberDTO>;
