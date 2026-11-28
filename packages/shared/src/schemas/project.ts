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

/** A board background image: PNG, JPEG or WebP up to 2 MB, typed by its bytes. */
export const BOARD_BACKGROUND_MAX_BYTES = 2 * 1024 * 1024;
export const BOARD_BACKGROUND_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
] as const;
/** How long a board background upload may take to arrive. */
export const BOARD_BACKGROUND_READ_DEADLINE_MS = 30_000;

/** What is stored: an image is its id (the file key), set only by the upload. */
export const ProjectBackground = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("color"), color: ColorName }),
	z.object({ kind: z.literal("image"), imageId: z.string() }),
]);
export type ProjectBackground = z.infer<typeof ProjectBackground>;

/** What a client sends: a colour of the palette, or `null` to clear. */
export const ProjectBackgroundInput = z.object({
	kind: z.literal("color"),
	color: ColorName,
});

/** What a client reads: the image is a private url, never a public one. */
export const ProjectBackgroundDTO = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("color"), color: ColorName }),
	z.object({ kind: z.literal("image"), url: z.string() }),
]);
export type ProjectBackgroundDTO = z.infer<typeof ProjectBackgroundDTO>;

export function boardBackgroundUrl(projectId: string, imageId: string): string {
	return `/api/v1/projects/${projectId}/background?v=${imageId}`;
}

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
		/** A palette colour, or `null` to clear; an image only comes by upload. */
		background: ProjectBackgroundInput.nullable().optional(),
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

/** What one person may do in one project, beyond reading it. */
export const ProjectRights = z.object({
	comment: z.boolean(),
	write: z.boolean(),
	manage: z.boolean(),
});
export type ProjectRights = z.infer<typeof ProjectRights>;

export const ProjectDetailDTO = ProjectDTO.extend({
	/** In position order. */
	statuses: z.array(StatusDTO),
	agentInstructions: z.string().optional(),
	cyclesEnabled: z.boolean(),
	/** Default length of a new cycle, 1 to 8 weeks. */
	cycleWeeks: z.number().int(),
	background: ProjectBackgroundDTO.nullable(),
	/** Whether the viewer follows the project (new tasks and closed ones). */
	following: z.boolean(),
	/** Whether the viewer may manage the project's public link (`project.share`). */
	canShare: z.boolean().default(false),
	/**
	 * What the viewer may do in the project (`project.comment`, `project.write`, `project.manage`),
	 * by the server's rules and any extension policy; an archived project still needs its archive
	 * applied on top. The server always sends it; optional so an older answer still parses.
	 */
	rights: ProjectRights.optional(),
});
export type ProjectDetailDTO = z.infer<typeof ProjectDetailDTO>;

export const ProjectAccessDTO = z.object({
	visibility: ProjectVisibility,
	teamIds: z.array(z.string()),
	memberIds: z.array(z.string()),
});
export type ProjectAccessDTO = z.infer<typeof ProjectAccessDTO>;
