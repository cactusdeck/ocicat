import { z } from "zod";
import { NOTIFICATION_KINDS } from "../realtimeLimits";
import {
	ContentWidth,
	Density,
	Email,
	InstanceName,
	Locale,
	Password,
	PersonName,
	Role,
	TaskView,
	ThemePref,
	WorkspaceName,
} from "./common";
import { MeUserDTO, NotifyPrefsPatch } from "./user";
import { WorkspaceDTO } from "./workspace";

export const SetupInput = z.object({
	instanceName: InstanceName,
	workspaceName: WorkspaceName,
	name: PersonName,
	email: Email,
	password: Password,
	/** The language of the screen they used; the instance default when absent. */
	locale: Locale.optional(),
	/** Checked by the HTTP layer before anything else; core ignores it. */
	setupToken: z.string().max(200).optional(),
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
	density: Density.optional(),
	contentWidth: ContentWidth.optional(),
	taskView: TaskView.optional(),
	notifyPrefs: NotifyPrefsPatch.optional(),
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

/** "Enviar enlace de verificación": `sent` is false when already verified, without mail, or when the mail failed. */
export const EmailVerificationRequestDTO = z.object({ sent: z.boolean() });
export type EmailVerificationRequestDTO = z.infer<
	typeof EmailVerificationRequestDTO
>;

/** The token of a `/verify-email/:token` link. */
export const VerifyEmailInput = z.object({ token: z.string().min(1).max(512) });
export type VerifyEmailInput = z.infer<typeof VerifyEmailInput>;

/** The token of an unsubscribe link (`/unsubscribe/:token`). */
export const UnsubscribeToken = z.string().min(1).max(512);

/**
 * What an unsubscribe link turned off: the kinds of notice the mail carried,
 * or the daily digest.
 */
export const UnsubscribeResultDTO = z.object({
	what: z.union([z.array(z.enum(NOTIFICATION_KINDS)), z.literal("digest")]),
});
export type UnsubscribeResultDTO = z.infer<typeof UnsubscribeResultDTO>;

export const MeDTO = z.object({
	user: MeUserDTO,
	workspaces: z.array(z.object({ workspace: WorkspaceDTO, role: Role })),
});
export type MeDTO = z.infer<typeof MeDTO>;

export const ProviderLoginInput = z.object({
	provider: z.enum(["google", "github"]),
	providerUserId: z.string().min(1).max(255),
	email: Email,
	emailVerified: z.boolean(),
	/** Trimmed; the service clips it to 80 and falls back to the email's local part when empty. */
	name: z.string().trim(),
	/** Only https URLs up to 2048 characters are kept by the service; anything else is dropped, not an error. */
	avatarUrl: z.string().optional(),
	inviteToken: z.string().min(1).max(512).optional(),
	/** The language of the screen they signed up from; the inviter's is never inherited. */
	locale: Locale.optional(),
});
export type ProviderLoginInput = z.infer<typeof ProviderLoginInput>;
