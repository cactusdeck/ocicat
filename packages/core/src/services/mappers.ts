import type { UserDTO, WorkspaceDTO } from "@cactusdeck/pulso-shared";
import type { users, workspaces } from "../db/schema";

export function toUserDTO(row: typeof users.$inferSelect): UserDTO {
	return {
		id: row.id,
		kind: row.kind,
		email: row.email,
		name: row.name,
		avatarUrl: row.avatarUrl,
		locale: row.locale as UserDTO["locale"],
		theme: row.theme as UserDTO["theme"],
		isInstanceAdmin: row.isInstanceAdmin,
		disabled: row.disabledAt !== null,
	};
}

export function toWorkspaceDTO(
	row: typeof workspaces.$inferSelect,
): WorkspaceDTO {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		createdAt: row.createdAt,
	};
}
