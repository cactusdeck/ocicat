import { z } from "zod";

/**
 * What an administrator (or a person acting on their own membership) did,
 * handed to extension listeners inside the transaction that did it. Ocicat
 * itself keeps no record of these; an extension may. The list is closed:
 * each kind is produced by the services named next to it.
 */
export const ADMIN_EVENT_KINDS = [
	/** `createInvitation`; `targetId` = the invitation. */
	"member.invited",
	/** `updateMember`, when the role changes; `targetId` = the person. */
	"member.role_changed",
	/** `removeMember`; `targetId` = the person. */
	"member.removed",
	/** Joining through an invitation (password form, session or Google/GitHub). */
	"member.joined",
	/** `leaveWorkspace`; the actor is the person who left. */
	"member.left",
	/** `revokeInvitation`; `targetId` = the invitation. */
	"invitation.revoked",
	/** `createToken`, `createAgentToken`; `targetId` = the token. OAuth tokens never. */
	"token.created",
	/** `revokeToken`, `revokeAgentToken`; `targetId` = the token. */
	"token.revoked",
	/** `createAgent`; `targetId` = the agent. */
	"agent.created",
	/** `updateAgent`, `setAgentWebhook`; `targetId` = the agent. */
	"agent.updated",
	/** `disableAgent`; `targetId` = the agent. */
	"agent.disabled",
	/** `enableAgent`; `targetId` = the agent. */
	"agent.enabled",
	/** `createWorkspace`. */
	"workspace.created",
	/** `updateWorkspace`, when the name or the slug changes. */
	"workspace.updated",
	/** `claimWorkspaceAdmin`: an installation admin made themselves admin of the workspace. */
	"workspace.claimed",
	/** `createProject`. */
	"project.created",
	/** `updateProject`, `setBoardBackgroundImage`, `clearBoardBackground`. */
	"project.updated",
	/** `setProjectArchived` (`data.archived` says which way). */
	"project.archived",
	/** `setProjectAccess`. */
	"project.access_changed",
	/**
	 * `createPublicLink`, `revokePublicLink`: `data.change` is `created` or
	 * `revoked`. Never the link, nor its token or any part of it.
	 */
	"project.shared",
	/** Any team created, renamed, deleted, or a member added or removed (`data.change`). */
	"team.changed",
	/** Any label created, renamed or recoloured, or deleted (`data.change`). */
	"label.changed",
	/**
	 * `updateWorkspace`, when the workspace's settings (`mcpAllowDelete`) change;
	 * `setTokenWriteGuard`, when its token write pause is set or lifted
	 * (`writePause`: `agents`, `all` or null).
	 */
	"settings.changed",
	/** `setUserDisabled(…, true)`; `targetId` = the person. */
	"user.disabled",
	/** `setUserDisabled(…, false)`; `targetId` = the person. */
	"user.enabled",
	/** `setInstanceAdmin`; `targetId` = the person. */
	"instance_admin.changed",
	/** `createUserResetLink`, `createMemberPasswordResetLink`; never the link itself. */
	"user.reset_link_created",
	/** Workspace webhooks and GitHub integrations created, changed, rotated or deleted (`data.change`). */
	"integration.changed",
	/** `startImport`; `targetId` = the import job. */
	"import.started",
	/** `updateInstanceAppearance`, `updateWorkspaceAppearance`. */
	"appearance.changed",
	/** `updateSmtpSettings`. Never the password. */
	"mail.changed",
	/**
	 * `saveLicenseKey`, `clearLicenseKey`, `recordModuleChange`: `data.change`
	 * is `key_set`, `key_removed`, `module_installed` or `module_removed`, with
	 * `edition` or `moduleId` and `moduleVersion`. Never the key, nor any part of it.
	 */
	"license.changed",
] as const;
export const AdminEventKind = z.enum(ADMIN_EVENT_KINDS);
export type AdminEventKind = z.infer<typeof AdminEventKind>;

/** Flat, non-secret facts: ids, names and plain values. */
export type AdminEventData = Record<string, string | number | boolean | null>;

export interface AdminEvent {
	kind: AdminEventKind;
	/** `null` for an installation-wide change (mail, a person's account). */
	workspaceId: string | null;
	projectId: string | null;
	/** What was changed: a person, token, agent, invitation, webhook… */
	targetId: string | null;
	/** Never a token, hash, password, secret or a link that carries one. */
	data: AdminEventData;
}
