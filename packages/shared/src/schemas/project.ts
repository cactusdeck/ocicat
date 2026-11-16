import { z } from "zod";
import { ColorName } from "../palette";
import { trimmed } from "./common";
import { StatusDTO } from "./status";

export const PROJECT_ICONS = [
	"box",
	"rocket",
	"code",
	"bug",
	"book",
	"palette",
	"megaphone",
	"chart",
	"users",
	"calendar",
	"heart",
	"star",
	"flag",
	"globe",
	"phone",
	"briefcase",
] as const;
export const ProjectIcon = z.enum(PROJECT_ICONS);
export type ProjectIcon = z.infer<typeof ProjectIcon>;

export const ProjectKey = z
	.string()
	.trim()
	.toUpperCase()
	.regex(/^[A-Z][A-Z0-9]{1,9}$/);
export const ProjectName = trimmed(1, 60);
export const ProjectVisibility = z.enum(["workspace", "restricted"]);
export type ProjectVisibility = z.infer<typeof ProjectVisibility>;

/** Read by agents through `get_context`. */
export const AGENT_INSTRUCTIONS_MAX = 20_000;
export const AgentInstructions = z.string().max(AGENT_INSTRUCTIONS_MAX);

export const CreateProjectInput = z.object({
	name: ProjectName,
	key: ProjectKey.optional(),
	color: ColorName.default("green"),
	icon: ProjectIcon.default("box"),
	description: z.string().trim().max(500).default(""),
	visibility: ProjectVisibility.default("workspace"),
	teamIds: z.array(z.string()).max(50).default([]),
	memberIds: z.array(z.string()).max(200).default([]),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const UpdateProjectInput = z
	.object({
		name: ProjectName.optional(),
		key: ProjectKey.optional(),
		color: ColorName.optional(),
		icon: ProjectIcon.optional(),
		description: z.string().trim().max(500).optional(),
		agentInstructions: AgentInstructions.optional(),
		cyclesEnabled: z.boolean().optional(),
		cycleWeeks: z.number().int().min(1).max(8).optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

/** Replaces the whole access list. */
export const SetProjectAccessInput = z.object({
	visibility: ProjectVisibility,
	teamIds: z.array(z.string()).max(50),
	memberIds: z.array(z.string()).max(200),
});
export type SetProjectAccessInput = z.infer<typeof SetProjectAccessInput>;

export const ProjectBriefDTO = z.object({
	id: z.string(),
	key: z.string(),
	name: z.string(),
	color: ColorName,
	icon: ProjectIcon,
});
export type ProjectBriefDTO = z.infer<typeof ProjectBriefDTO>;

export const ProjectDTO = ProjectBriefDTO.extend({
	workspaceId: z.string(),
	description: z.string(),
	visibility: ProjectVisibility,
	archivedAt: z.number().nullable(),
	createdAt: z.number(),
});
export type ProjectDTO = z.infer<typeof ProjectDTO>;

export const ProjectDetailDTO = ProjectDTO.extend({
	/** In position order. */
	statuses: z.array(StatusDTO),
	agentInstructions: z.string().optional(),
	cyclesEnabled: z.boolean(),
	/** Default length of a new cycle, 1 to 8 weeks. */
	cycleWeeks: z.number().int(),
});
export type ProjectDetailDTO = z.infer<typeof ProjectDetailDTO>;

export const ProjectAccessDTO = z.object({
	visibility: ProjectVisibility,
	teamIds: z.array(z.string()),
	memberIds: z.array(z.string()),
});
export type ProjectAccessDTO = z.infer<typeof ProjectAccessDTO>;
