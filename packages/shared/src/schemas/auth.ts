import { z } from "zod";
import {
	Email,
	InstanceName,
	Locale,
	Password,
	PersonName,
	Role,
	ThemePref,
	WorkspaceName,
} from "./common";
import { UserDTO } from "./user";
import { WorkspaceDTO } from "./workspace";

export const SetupInput = z.object({
	instanceName: InstanceName,
	workspaceName: WorkspaceName,
	name: PersonName,
	email: Email,
	password: Password,
});
export type SetupInput = z.infer<typeof SetupInput>;

export const LoginInput = z.object({
	email: Email,
	password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof LoginInput>;

export const UpdateProfileInput = z.object({
	name: PersonName.optional(),
	locale: Locale.optional(),
	theme: ThemePref.optional(),
});
export type UpdateProfileInput = z.infer<typeof UpdateProfileInput>;

export const ChangePasswordInput = z.object({
	currentPassword: z.string().min(1).max(128),
	newPassword: Password,
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInput>;

export const ResetRequestInput = z.object({ email: Email });
export type ResetRequestInput = z.infer<typeof ResetRequestInput>;

export const ResetConfirmInput = z.object({
	token: z.string().min(1),
	password: Password,
});
export type ResetConfirmInput = z.infer<typeof ResetConfirmInput>;

export const MeDTO = z.object({
	user: UserDTO,
	workspaces: z.array(z.object({ workspace: WorkspaceDTO, role: Role })),
});
export type MeDTO = z.infer<typeof MeDTO>;
