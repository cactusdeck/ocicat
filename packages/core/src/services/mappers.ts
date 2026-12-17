import {
	type AttachmentDTO,
	attachmentUrl,
	boardBackgroundUrl,
	type CycleDTO,
	type InvitationDTO,
	type MemberDTO,
	type MeUserDTO,
	ProjectBackground,
	type ProjectBackgroundDTO,
	type ProjectBriefDTO,
	type ProjectDTO,
	type TeamDTO,
	type UserDTO,
	type WorkspaceDTO,
} from "@ocicat/shared";
import type {
	attachments,
	cycles,
	invitations,
	memberships,
	projects,
	teams,
	users,
	workspaces,
} from "../db/schema";
import { cycleState, parseCycleSummary } from "./cycleRules";
import { notifyPrefsOf } from "./notifyPrefs";

export function toUserDTO(row: typeof users.$inferSelect): UserDTO {
	return {
		id: row.id,
		kind: row.kind,
		email: row.email,
		name: row.name,
		avatarUrl: row.avatarUrl,
		locale: row.locale as UserDTO["locale"],
		theme: row.theme as UserDTO["theme"],
		density: row.density as UserDTO["density"],
		contentWidth: row.contentWidth as UserDTO["contentWidth"],
		taskView: row.taskView as UserDTO["taskView"],
		isInstanceAdmin: row.isInstanceAdmin,
		disabled: row.disabledAt !== null,
		emailVerified: row.emailVerifiedAt !== null,
	};
}

export function toMeUserDTO(row: typeof users.$inferSelect): MeUserDTO {
	return {
		...toUserDTO(row),
		hasPassword: row.passwordHash !== null,
		notifyPrefs: notifyPrefsOf(row),
	};
}

/**
 * `writesPaused`: the viewer is one of its admins and the workspace's token
 * write pause is in force. Only then does the DTO say `tokenWritesPaused`
 * (otherwise it is absent, as before the pause existed).
 */
export function toWorkspaceDTO(
	row: typeof workspaces.$inferSelect,
	opts: { writesPaused?: boolean } = {},
): WorkspaceDTO {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		createdAt: row.createdAt,
		mcpAllowDelete: row.mcpAllowDelete,
		...(opts.writesPaused ? { tokenWritesPaused: true } : {}),
	};
}

export function toMemberDTO(
	user: typeof users.$inferSelect,
	membership: typeof memberships.$inferSelect,
	teamIds: string[],
): MemberDTO {
	return {
		user: toUserDTO(user),
		role: membership.role as MemberDTO["role"],
		teamIds,
		joinedAt: membership.createdAt,
	};
}

export function toTeamDTO(
	row: typeof teams.$inferSelect,
	memberIds: string[],
): TeamDTO {
	return { id: row.id, name: row.name, memberIds };
}

export function parseTeamIds(json: string): string[] {
	try {
		const parsed: unknown = JSON.parse(json);
		return Array.isArray(parsed)
			? parsed.filter((v): v is string => typeof v === "string")
			: [];
	} catch {
		return [];
	}
}

export function toInvitationDTO(
	row: typeof invitations.$inferSelect,
): InvitationDTO {
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		email: row.email,
		role: row.role as InvitationDTO["role"],
		teamIds: parseTeamIds(row.teamIds),
		createdBy: row.createdBy,
		createdAt: row.createdAt,
		expiresAt: row.expiresAt,
	};
}

export function toProjectBriefDTO(
	row: typeof projects.$inferSelect,
): ProjectBriefDTO {
	return {
		id: row.id,
		key: row.key,
		name: row.name,
		color: row.color as ProjectBriefDTO["color"],
		icon: row.icon as ProjectBriefDTO["icon"],
	};
}

export function toProjectDTO(row: typeof projects.$inferSelect): ProjectDTO {
	return {
		...toProjectBriefDTO(row),
		workspaceId: row.workspaceId,
		description: row.description,
		visibility: row.visibility as ProjectDTO["visibility"],
		archivedAt: row.archivedAt,
		createdAt: row.createdAt,
	};
}

/** The stored background of a project as a client sees it; an unreadable value is none. */
export function toBackgroundDTO(
	projectId: string,
	raw: string | null,
): ProjectBackgroundDTO | null {
	if (raw === null) return null;
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	const parsed = ProjectBackground.safeParse(value);
	if (!parsed.success) return null;
	return parsed.data.kind === "color"
		? parsed.data
		: {
				kind: "image",
				url: boardBackgroundUrl(projectId, parsed.data.imageId),
			};
}

export function toAttachmentDTO(
	row: typeof attachments.$inferSelect,
): AttachmentDTO {
	return {
		id: row.id,
		taskId: row.taskId,
		name: row.name,
		contentType: row.contentType,
		size: row.size,
		uploadedBy: row.uploadedBy,
		createdAt: row.createdAt,
		url: attachmentUrl(row.id),
	};
}

/** A cycle as the caller sees it: the state is derived from the caller's `today`. */
export function toCycleDTO(
	row: typeof cycles.$inferSelect,
	today: string,
): CycleDTO {
	return {
		id: row.id,
		projectId: row.projectId,
		number: row.number,
		name: row.name,
		startDate: row.startDate,
		endDate: row.endDate,
		state: cycleState(row, today),
		closedAt: row.closedAt,
		summary: parseCycleSummary(row.summary),
	};
}
