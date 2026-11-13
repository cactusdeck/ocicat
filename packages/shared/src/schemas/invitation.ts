import { z } from "zod";
import { Email, Locale, Password, PersonName, Role } from "./common";

export const CreateInvitationInput = z
	.object({
		email: Email.optional(),
		role: Role,
		teamIds: z.array(z.string()).default([]),
	})
	.refine((v) => v.email !== undefined || v.role !== "admin", {
		path: ["role"],
		message: "Open invitation links cannot grant the admin role",
	});
export type CreateInvitationInput = z.infer<typeof CreateInvitationInput>;

export const AcceptInvitationInput = z.object({
	// Required by the service only for open links accepted without a session.
	email: Email.optional(),
	name: PersonName.optional(),
	password: Password.optional(),
	/** The language of the screen used to create the account; ignored with a session. */
	locale: Locale.optional(),
});
export type AcceptInvitationInput = z.infer<typeof AcceptInvitationInput>;

export const InvitationDTO = z.object({
	id: z.string(),
	workspaceId: z.string(),
	email: z.string().nullable(),
	role: Role,
	teamIds: z.array(z.string()),
	createdBy: z.string(),
	createdAt: z.number(),
	expiresAt: z.number(),
});
export type InvitationDTO = z.infer<typeof InvitationDTO>;

export const InvitationPreviewDTO = z.object({
	workspaceName: z.string(),
	inviterName: z.string(),
	email: z.string().nullable(),
	role: Role,
	accountExists: z.boolean(),
});
export type InvitationPreviewDTO = z.infer<typeof InvitationPreviewDTO>;
