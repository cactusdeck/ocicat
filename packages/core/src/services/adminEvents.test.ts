import {
	ADMIN_EVENT_KINDS,
	type AdminEvent,
	type AdminEventKind,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { teams } from "../db/schema";
import { afterCommitIdle, runTx } from "../db/tx";
import type { AdminEventHookArgs, AfterCommitEvent } from "../extensions";
import {
	expectDefined,
	seedInvitation,
	seedLabel,
	seedMembership,
	seedTeam,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { byteStream } from "../testing/importFixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	claimWorkspaceAdmin,
	createUserResetLink,
	setInstanceAdmin,
} from "./admin";
import {
	createAgent,
	createAgentToken,
	disableAgent,
	enableAgent,
	revokeAgentToken,
	setAgentWebhook,
	updateAgent,
} from "./agents";
import {
	updateInstanceAppearance,
	updateWorkspaceAppearance,
} from "./appearance";
import {
	clearBoardBackground,
	setBoardBackgroundImage,
} from "./boardBackgrounds";
import {
	createGithubIntegration,
	deleteGithubIntegration,
	rotateGithubSecret,
	updateGithubIntegration,
} from "./githubEvents";
import {
	getImport,
	readImportFile,
	startImport,
	uploadImport,
} from "./imports";
import {
	acceptInvitation,
	createInvitation,
	revokeInvitation,
} from "./invitations";
import { createLabel, deleteLabel, updateLabel } from "./labels";
import { clearLicenseKey, recordModuleChange, saveLicenseKey } from "./license";
import { updateSmtpSettings } from "./mailSettings";
import {
	leaveWorkspace,
	removeMember,
	setUserDisabled,
	updateMember,
} from "./members";
import { createMemberPasswordResetLink } from "./passwordReset";
import {
	createProject,
	setProjectAccess,
	setProjectArchived,
	updateProject,
} from "./projects";
import { createPublicLink, revokePublicLink } from "./publicLinks";
import {
	addTeamMember,
	createTeam,
	deleteTeam,
	removeTeamMember,
	updateTeam,
} from "./teams";
import { createToken, revokeToken } from "./tokens";
import { setTokenWriteGuard } from "./tokenWriteGuard";
import { createWebhook, deleteWebhook, updateWebhook } from "./webhooks";
import {
	createWorkspace,
	liftTokenWriteGuard,
	updateWorkspace,
} from "./workspaces";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const SECRET_KEY = /token|secret|password|hash/i;
/** Not a real key: only its text must never reach an event. */
const LICENSE_KEY = "PULSO1.bGljZW5jaWEtZGUtcHJ1ZWJh.ZmlybWEtZGUtcHJ1ZWJh";

/** Everything the admin services need, made before the spy is plugged in. */
async function world() {
	const w = await setupTasks();
	const { ctx, ana, bob, ws } = w;
	const admin: Actor = {
		kind: "user",
		userId: ana.id,
		via: "web",
		sessionId: "s1",
	};
	const other = await seedUser(ctx, { name: "Another" });
	await seedMembership(ctx, { workspaceId: ws.id, userId: other.id });
	const label = await seedLabel(ctx, { workspaceId: ws.id });
	const team = await seedTeam(ctx, { workspaceId: ws.id, memberIds: [bob.id] });
	const invitation = await seedInvitation(ctx, {
		workspaceId: ws.id,
		createdBy: ana.id,
	});
	const agent = await createAgent(ctx, admin, {
		workspaceId: ws.id,
		name: "Bot",
	});
	const agentToken = await createAgentToken(ctx, admin, agent.id, {
		workspaceId: ws.id,
		name: "t",
		scope: "read",
		projectIds: null,
		expiresInDays: 7,
	});
	const apiToken = await createToken(ctx, admin, ws.id, {
		workspaceId: ws.id,
		name: "mine",
		scope: "read",
		projectIds: null,
		expiresInDays: 7,
	});
	const webhook = await createWebhook(ctx, admin, ws.id, {
		url: "https://hooks.example.com/pulso",
		events: ["task.created"],
	});
	const github = await createGithubIntegration(ctx, admin, ws.id, {
		label: "acme/web",
	});
	const upload = await uploadImport(
		ctx,
		admin,
		ws.id,
		{ source: "jira", fileName: "x.csv" },
		byteStream("Summary,Issue key,Status\nOne,IMP-1,To Do\n"),
	);
	await readImportFile(ctx, upload.id);
	const elsewhere = await seedWorkspace(ctx, { name: "Other" });
	return {
		...w,
		admin,
		other,
		label,
		team,
		invitation,
		agent,
		agentTokenId: agentToken.id,
		apiTokenId: apiToken.id,
		webhookId: webhook.webhook.id,
		githubId: github.integration.id,
		upload,
		elsewhere,
	};
}
type World = Awaited<ReturnType<typeof world>>;

/** What the event must say; `undefined` fields are not checked. */
type Expected = Partial<
	Pick<AdminEvent, "workspaceId" | "projectId" | "targetId">
> & {
	data?: Record<string, unknown>;
	actor?: string;
};

interface Case {
	kind: AdminEventKind;
	service: string;
	/** Calls the real service; may return text that must never reach the event (a secret, a link). */
	run: (w: World) => Promise<unknown>;
	expected: (w: World, result: unknown) => Expected;
}

const ws = (w: World) => ({ workspaceId: w.ws.id });
const project = (w: World) => ({
	workspaceId: w.ws.id,
	projectId: w.project.id,
	targetId: w.project.id,
});

const CASES: Case[] = [
	{
		kind: "member.invited",
		service: "createInvitation",
		run: (w: World) =>
			createInvitation(w.ctx, w.admin, w.ws.id, {
				role: "member",
				teamIds: [],
				email: "newcomer@team.com",
			}),
		expected: (w, r) => ({
			...ws(w),
			projectId: null,
			targetId: (r as { invitation: { id: string } }).invitation.id,
			data: { role: "member", email: "newcomer@team.com" },
		}),
	},
	{
		kind: "member.role_changed",
		service: "updateMember",
		run: (w: World) =>
			updateMember(w.ctx, w.admin, w.ws.id, w.other.id, { role: "guest" }),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.other.id,
			data: { role: "guest", from: "member" },
		}),
	},
	{
		kind: "member.removed",
		service: "removeMember",
		run: (w: World) => removeMember(w.ctx, w.admin, w.ws.id, w.other.id),
		expected: (w: World) => ({ ...ws(w), targetId: w.other.id }),
	},
	{
		kind: "member.joined",
		service: "acceptInvitation (new account)",
		run: (w: World) =>
			acceptInvitation(w.ctx, null, w.invitation.token, {
				email: "arrives@team.com",
				name: "Arrives",
				password: "correct horse battery",
			}),
		expected: (w, r) => {
			const id = (r as { user: { id: string } }).user.id;
			return {
				...ws(w),
				targetId: id,
				actor: id,
				data: { role: "member", invitationId: w.invitation.id },
			};
		},
	},
	{
		kind: "member.joined",
		service: "acceptInvitation (signed in)",
		run: async (w: World) => {
			const carl = await seedUser(w.ctx, { name: "Carl" });
			await acceptInvitation(w.ctx, as(carl.id), w.invitation.token, {});
			return carl.id;
		},
		expected: (w, r) => ({
			...ws(w),
			targetId: r as string,
			actor: r as string,
		}),
	},
	{
		kind: "member.left",
		service: "leaveWorkspace",
		run: (w: World) => leaveWorkspace(w.ctx, as(w.other.id), w.ws.id),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.other.id,
			actor: w.other.id,
		}),
	},
	{
		kind: "invitation.revoked",
		service: "revokeInvitation",
		run: (w: World) => revokeInvitation(w.ctx, w.admin, w.invitation.id),
		expected: (w: World) => ({ ...ws(w), targetId: w.invitation.id }),
	},
	{
		kind: "token.created",
		service: "createToken",
		run: (w: World) =>
			createToken(w.ctx, w.admin, w.ws.id, {
				workspaceId: w.ws.id,
				name: "new",
				scope: "write",
				projectIds: null,
				expiresInDays: 7,
			}),
		expected: (w, r) => ({
			...ws(w),
			targetId: (r as { id: string }).id,
			data: { name: "new", scope: "write", ownerId: w.ana.id },
		}),
	},
	{
		kind: "token.created",
		service: "createAgentToken",
		run: (w: World) =>
			createAgentToken(w.ctx, w.admin, w.agent.id, {
				workspaceId: w.ws.id,
				name: "bot",
				scope: "read",
				projectIds: null,
				expiresInDays: 7,
			}),
		expected: (w, r) => ({
			...ws(w),
			targetId: (r as { id: string }).id,
			actor: w.ana.id,
			data: { ownerId: w.agent.id },
		}),
	},
	{
		kind: "token.revoked",
		service: "revokeToken",
		run: (w: World) => revokeToken(w.ctx, w.admin, w.apiTokenId),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.apiTokenId,
			data: { ownerId: w.ana.id },
		}),
	},
	{
		kind: "token.revoked",
		service: "revokeAgentToken",
		run: (w: World) =>
			revokeAgentToken(w.ctx, w.admin, w.agent.id, w.agentTokenId),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.agentTokenId,
			data: { ownerId: w.agent.id },
		}),
	},
	{
		kind: "agent.created",
		service: "createAgent",
		run: (w: World) =>
			createAgent(w.ctx, w.admin, { workspaceId: w.ws.id, name: "Other" }),
		expected: (w, r) => ({
			...ws(w),
			targetId: (r as { id: string }).id,
			data: { name: "Other" },
		}),
	},
	{
		kind: "agent.updated",
		service: "updateAgent",
		run: (w: World) =>
			updateAgent(w.ctx, w.admin, w.agent.id, { name: "Nuevo" }),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.agent.id,
			data: { name: "Nuevo" },
		}),
	},
	{
		kind: "agent.updated",
		service: "setAgentWebhook",
		run: (w: World) =>
			setAgentWebhook(w.ctx, w.admin, w.agent.id, {
				url: "https://hooks.example.com/bot?key=abc",
			}),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.agent.id,
			data: { change: "webhook_set" },
		}),
	},
	{
		kind: "agent.disabled",
		service: "disableAgent",
		run: (w: World) => disableAgent(w.ctx, w.admin, w.agent.id),
		expected: (w: World) => ({ ...ws(w), targetId: w.agent.id }),
	},
	{
		kind: "agent.enabled",
		service: "enableAgent",
		run: async (w: World) => {
			unplug(w);
			await disableAgent(w.ctx, w.admin, w.agent.id);
			plug(w);
			return enableAgent(w.ctx, w.admin, w.agent.id);
		},
		expected: (w: World) => ({ ...ws(w), targetId: w.agent.id }),
	},
	{
		kind: "workspace.created",
		service: "createWorkspace",
		run: (w: World) => createWorkspace(w.ctx, w.admin, { name: "New space" }),
		expected: (_w, r) => ({
			workspaceId: (r as { id: string }).id,
			projectId: null,
			targetId: (r as { id: string }).id,
			data: { name: "New space" },
		}),
	},
	{
		kind: "workspace.updated",
		service: "updateWorkspace (name)",
		run: (w: World) =>
			updateWorkspace(w.ctx, w.admin, w.ws.id, { name: "Another name" }),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.ws.id,
			data: { name: "Another name" },
		}),
	},
	{
		kind: "workspace.claimed",
		service: "claimWorkspaceAdmin",
		run: (w: World) => claimWorkspaceAdmin(w.ctx, w.admin, w.elsewhere.id),
		expected: (w: World) => ({
			workspaceId: w.elsewhere.id,
			targetId: w.ana.id,
			data: { from: null },
		}),
	},
	{
		kind: "project.created",
		service: "createProject",
		run: (w: World) =>
			createProject(w.ctx, w.admin, w.ws.id, { name: "Nuevo" }),
		expected: (w, r) => ({
			...ws(w),
			projectId: (r as { id: string }).id,
			targetId: (r as { id: string }).id,
			data: { name: "Nuevo" },
		}),
	},
	{
		kind: "project.updated",
		service: "updateProject",
		run: (w: World) =>
			updateProject(w.ctx, w.admin, w.project.id, { name: "Renombrado" }),
		expected: (w: World) => ({ ...project(w), data: { name: "Renombrado" } }),
	},
	{
		kind: "project.updated",
		service: "setBoardBackgroundImage",
		run: (w: World) =>
			setBoardBackgroundImage(
				w.ctx,
				w.admin,
				w.project.id,
				{ contentType: "image/png" },
				new ReadableStream<Uint8Array>({
					start(c) {
						c.enqueue(PNG);
						c.close();
					},
				}),
			),
		expected: (w: World) => ({ ...project(w), data: { fields: "background" } }),
	},
	{
		kind: "project.updated",
		service: "clearBoardBackground",
		run: async (w: World) => {
			unplug(w);
			await updateProject(w.ctx, w.admin, w.project.id, {
				background: { kind: "color", color: "red" },
			});
			plug(w);
			return clearBoardBackground(w.ctx, w.admin, w.project.id);
		},
		expected: (w: World) => ({ ...project(w), data: { fields: "background" } }),
	},
	{
		kind: "project.archived",
		service: "setProjectArchived",
		run: (w: World) => setProjectArchived(w.ctx, w.admin, w.project.id, true),
		expected: (w: World) => ({ ...project(w), data: { archived: true } }),
	},
	{
		kind: "project.access_changed",
		service: "setProjectAccess",
		run: (w: World) =>
			setProjectAccess(w.ctx, w.admin, w.project.id, {
				visibility: "restricted",
				teamIds: [w.team.id],
				memberIds: [],
			}),
		expected: (w: World) => ({
			...project(w),
			data: { visibility: "restricted", teams: 1, members: 0 },
		}),
	},
	{
		kind: "project.shared",
		service: "createPublicLink",
		// The result carries the link (`url`): the event must not.
		run: (w: World) => createPublicLink(w.ctx, w.admin, w.project.id),
		expected: (w: World) => ({ ...project(w), data: { change: "created" } }),
	},
	{
		kind: "project.shared",
		service: "revokePublicLink",
		run: async (w: World) => {
			unplug(w);
			await createPublicLink(w.ctx, w.admin, w.project.id);
			plug(w);
			return revokePublicLink(w.ctx, w.admin, w.project.id);
		},
		expected: (w: World) => ({ ...project(w), data: { change: "revoked" } }),
	},
	...(
		[
			[
				"createTeam",
				(w: World) => createTeam(w.ctx, w.admin, w.ws.id, { name: "Team 2" }),
				"created",
			],
			[
				"updateTeam",
				(w: World) => updateTeam(w.ctx, w.admin, w.team.id, { name: "Other" }),
				"renamed",
			],
			[
				"deleteTeam",
				(w: World) => deleteTeam(w.ctx, w.admin, w.team.id),
				"deleted",
			],
			[
				"addTeamMember",
				(w: World) => addTeamMember(w.ctx, w.admin, w.team.id, w.other.id),
				"member_added",
			],
			[
				"removeTeamMember",
				(w: World) => removeTeamMember(w.ctx, w.admin, w.team.id, w.bob.id),
				"member_removed",
			],
		] as const
	).map(
		([service, run, change]): Case => ({
			kind: "team.changed",
			service,
			run,
			expected: (w, r) => ({
				...ws(w),
				targetId:
					service === "createTeam" ? (r as { id: string }).id : w.team.id,
				data: { change },
			}),
		}),
	),
	...(
		[
			[
				"createLabel",
				(w: World) =>
					createLabel(w.ctx, w.admin, w.ws.id, { name: "new", color: "red" }),
				"created",
			],
			[
				"updateLabel",
				(w: World) =>
					updateLabel(w.ctx, w.admin, w.label.id, { name: "another" }),
				"updated",
			],
			[
				"deleteLabel",
				(w: World) => deleteLabel(w.ctx, w.admin, w.label.id),
				"deleted",
			],
		] as const
	).map(
		([service, run, change]): Case => ({
			kind: "label.changed",
			service,
			run,
			expected: (w, r) => ({
				...ws(w),
				targetId:
					service === "createLabel" ? (r as { id: string }).id : w.label.id,
				data: { change },
			}),
		}),
	),
	{
		kind: "settings.changed",
		service: "updateWorkspace (mcpAllowDelete)",
		run: (w: World) =>
			updateWorkspace(w.ctx, w.admin, w.ws.id, { mcpAllowDelete: true }),
		expected: (w: World) => ({
			...ws(w),
			targetId: w.ws.id,
			data: { mcpAllowDelete: true },
		}),
	},
	{
		kind: "settings.changed",
		service: "liftTokenWriteGuard (writePause)",
		run: async (w: World) => {
			unplug(w);
			await runTx(w.ctx, (tx) =>
				setTokenWriteGuard(w.ctx, tx, w.admin, w.ws.id, {
					extensionId: "gone",
					who: "agents",
				}),
			);
			plug(w);
			await liftTokenWriteGuard(w.ctx, w.admin, w.ws.id);
		},
		expected: (w: World) => ({
			...ws(w),
			targetId: w.ws.id,
			data: { writePause: null },
		}),
	},
	{
		kind: "user.disabled",
		service: "setUserDisabled(true)",
		run: (w: World) => setUserDisabled(w.ctx, w.admin, w.bob.id, true),
		expected: (w: World) => ({
			workspaceId: null,
			projectId: null,
			targetId: w.bob.id,
		}),
	},
	{
		kind: "user.enabled",
		service: "setUserDisabled(false)",
		run: async (w: World) => {
			unplug(w);
			await setUserDisabled(w.ctx, w.admin, w.bob.id, true);
			plug(w);
			return setUserDisabled(w.ctx, w.admin, w.bob.id, false);
		},
		expected: (w: World) => ({ workspaceId: null, targetId: w.bob.id }),
	},
	{
		kind: "instance_admin.changed",
		service: "setInstanceAdmin",
		run: (w: World) =>
			setInstanceAdmin(w.ctx, w.admin, w.bob.id, { isInstanceAdmin: true }),
		expected: (w: World) => ({
			workspaceId: null,
			targetId: w.bob.id,
			data: { isInstanceAdmin: true },
		}),
	},
	{
		kind: "user.reset_link_created",
		service: "createUserResetLink",
		run: (w: World) => createUserResetLink(w.ctx, w.admin, w.bob.id),
		expected: (w: World) => ({ workspaceId: null, targetId: w.bob.id }),
	},
	{
		kind: "user.reset_link_created",
		service: "createMemberPasswordResetLink",
		run: (w: World) =>
			createMemberPasswordResetLink(w.ctx, w.admin, w.ws.id, w.bob.id),
		expected: (w: World) => ({ ...ws(w), targetId: w.bob.id }),
	},
	...(
		[
			[
				"createWebhook",
				(w: World) =>
					createWebhook(w.ctx, w.admin, w.ws.id, {
						url: "https://hooks.example.com/other?key=abc",
						events: ["task.updated"],
					}),
				{ integration: "webhook", change: "created" },
			],
			[
				"updateWebhook",
				(w: World) =>
					updateWebhook(w.ctx, w.admin, w.webhookId, { active: false }),
				{ integration: "webhook", change: "updated", rotated: false },
			],
			[
				"updateWebhook (rotate)",
				(w: World) =>
					updateWebhook(w.ctx, w.admin, w.webhookId, { rotateSecret: true }),
				{ integration: "webhook", change: "updated", rotated: true },
			],
			[
				"deleteWebhook",
				(w: World) => deleteWebhook(w.ctx, w.admin, w.webhookId),
				{ integration: "webhook", change: "deleted" },
			],
			[
				"createGithubIntegration",
				(w: World) =>
					createGithubIntegration(w.ctx, w.admin, w.ws.id, {
						label: "acme/api",
					}),
				{ integration: "github", change: "created", label: "acme/api" },
			],
			[
				"updateGithubIntegration",
				(w: World) =>
					updateGithubIntegration(w.ctx, w.admin, w.githubId, {
						moveOnOpen: false,
					}),
				{ integration: "github", change: "updated" },
			],
			[
				"rotateGithubSecret",
				(w: World) => rotateGithubSecret(w.ctx, w.admin, w.githubId),
				{ integration: "github", change: "updated", rotated: true },
			],
			[
				"deleteGithubIntegration",
				(w: World) => deleteGithubIntegration(w.ctx, w.admin, w.githubId),
				{ integration: "github", change: "deleted" },
			],
		] as const
	).map(
		([service, run, data]): Case => ({
			kind: "integration.changed",
			service,
			run,
			expected: (w, r) => {
				const created = r as {
					webhook?: { id: string };
					integration?: { id: string };
				} | null;
				const targetId = service.startsWith("create")
					? expectDefined(created?.webhook?.id ?? created?.integration?.id)
					: data.integration === "webhook"
						? w.webhookId
						: w.githubId;
				return { ...ws(w), targetId, data };
			},
		}),
	),
	{
		kind: "import.started",
		service: "startImport",
		run: async (w: World) => {
			const preview = expectDefined(
				(await getImport(w.ctx, w.admin, w.upload.id)).preview,
			);
			return startImport(w.ctx, w.admin, w.upload.id, {
				projects: preview.projects.map(({ externalId, key, name }) => ({
					externalId,
					key,
					name,
				})),
			});
		},
		expected: (w: World) => ({
			...ws(w),
			targetId: w.upload.id,
			data: { source: "jira", projects: 1, tasks: 1 },
		}),
	},
	{
		kind: "appearance.changed",
		service: "updateInstanceAppearance",
		run: (w: World) =>
			updateInstanceAppearance(w.ctx, w.admin, { accent: "#112233" }),
		expected: () => ({ workspaceId: null, projectId: null, targetId: null }),
	},
	{
		kind: "appearance.changed",
		service: "updateWorkspaceAppearance",
		run: (w: World) =>
			updateWorkspaceAppearance(w.ctx, w.admin, w.ws.id, { accent: "#112233" }),
		expected: (w: World) => ({ ...ws(w), targetId: w.ws.id }),
	},
	{
		kind: "mail.changed",
		service: "updateSmtpSettings",
		run: (w: World) =>
			updateSmtpSettings(w.ctx, w.admin, {
				host: "smtp.x.com",
				port: 587,
				security: "starttls",
				username: "pulso",
				password: "s3cr3t-smtp-pw",
				fromAddress: "no-reply@x.com",
			}),
		expected: () => ({
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: { configured: true, host: "smtp.x.com", port: 587 },
		}),
	},
	{
		kind: "license.changed",
		service: "saveLicenseKey",
		run: (w: World) =>
			saveLicenseKey(w.ctx, w.admin, { key: LICENSE_KEY, edition: "agency" }),
		expected: () => ({
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: { change: "key_set", edition: "agency" },
		}),
	},
	{
		kind: "license.changed",
		service: "clearLicenseKey",
		run: async (w: World) => {
			unplug(w);
			await saveLicenseKey(w.ctx, w.admin, {
				key: LICENSE_KEY,
				edition: "pro",
			});
			plug(w);
			return clearLicenseKey(w.ctx, w.admin);
		},
		expected: () => ({
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: { change: "key_removed" },
		}),
	},
	{
		kind: "license.changed",
		service: "recordModuleChange",
		run: (w: World) =>
			recordModuleChange(w.ctx, w.admin, {
				change: "module_installed",
				moduleId: "sample",
				moduleVersion: "1.2.0",
			}),
		expected: () => ({
			workspaceId: null,
			projectId: null,
			targetId: null,
			data: {
				change: "module_installed",
				moduleId: "sample",
				moduleVersion: "1.2.0",
			},
		}),
	},
];

/** Every event the spy saw, by the world it was plugged into. */
const seen = new WeakMap<World, AdminEventHookArgs[]>();

const afterSeen = new WeakMap<World, AfterCommitEvent[]>();

/** Plugs the spies in (again), keeping what they saw so far. */
function plug(w: World): void {
	const list = seen.get(w) ?? [];
	seen.set(w, list);
	const after = afterSeen.get(w) ?? [];
	afterSeen.set(w, after);
	w.ctx.hooks.adminEvents = [async (a) => void list.push(a)];
	w.ctx.hooks.afterCommit = [async (e) => void after.push(e)];
}

/** Takes the spies out while a case prepares its world. */
function unplug(w: World): void {
	w.ctx.hooks.adminEvents = [];
	w.ctx.hooks.afterCommit = [];
}

/** What the result carries that the event must not: tokens, secrets and links (which may hold either). */
function secretsOf(value: unknown, out: string[] = []): string[] {
	if (value && typeof value === "object")
		for (const [key, v] of Object.entries(value)) {
			if (typeof v === "string" && /token|secret|url/i.test(key)) out.push(v);
			else secretsOf(v, out);
		}
	return out;
}

const actorId = (a: Actor) => (a.kind === "user" ? a.userId : null);

describe("admin events: one per kind, from the real service", () => {
	it("every kind is produced by at least one service below", () => {
		expect([...new Set(CASES.map((c) => c.kind))].sort()).toEqual(
			[...ADMIN_EVENT_KINDS].sort(),
		);
	});

	describe.each(CASES.map((c) => [`${c.kind} ← ${c.service}`, c] as const))(
		"%s",
		(_name, c) => {
			it("reaches the listener inside the transaction and afterCommit after it, without secrets", async () => {
				const w = await world();
				plug(w);
				const result = await c.run(w);
				await afterCommitIdle(w.ctx);
				const events = (seen.get(w) ?? []).filter(
					(a) => a.event.kind === c.kind,
				);
				expect(events).toHaveLength(1);
				const args = expectDefined(events[0]);
				const want = c.expected(w, result);
				const { data, actor, ...ids } = want;
				expect(args.event).toMatchObject(ids);
				if (data) expect(args.event.data).toMatchObject(data);
				expect(actorId(args.actor)).toBe(actor ?? w.ana.id);
				// Listeners read and write through the transaction.
				expect(args.ctx.db).toBe(args.tx);
				for (const [key, value] of Object.entries(args.event.data)) {
					expect(key).not.toMatch(SECRET_KEY);
					expect(["string", "number", "boolean"]).toContain(
						value === null ? "string" : typeof value,
					);
				}
				const text = JSON.stringify(args.event);
				for (const secret of secretsOf(result))
					expect(text).not.toContain(secret);
				expect(text).not.toContain("s3cr3t-smtp-pw");
				expect(text).not.toContain("key=abc");
				expect(text).not.toContain("bGljZW5jaWEtZGUtcHJ1ZWJh");
				expect(text).not.toContain(LICENSE_KEY.slice(-6));
				const committed = (afterSeen.get(w) ?? []).filter(
					(e) => e.kind === "admin" && e.event.kind === c.kind,
				);
				expect(committed).toHaveLength(1);
				expect(committed[0]).toMatchObject({ event: args.event });
			});
		},
	);
});

describe("admin events: failure and silence", () => {
	it("a listener that throws undoes the change, and afterCommit never hears of it", async () => {
		const w = await world();
		const after: AfterCommitEvent[] = [];
		w.ctx.hooks.afterCommit = [async (e) => void after.push(e)];
		w.ctx.hooks.adminEvents = [
			async () => {
				throw new Error("audit refused");
			},
		];
		const err = await rejection(
			createTeam(w.ctx, w.admin, w.ws.id, { name: "Fantasma" }),
		);
		expect(err?.message).toBe("audit refused");
		await afterCommitIdle(w.ctx);
		const ghosts = await w.ctx.db
			.select()
			.from(teams)
			.where(eq(teams.name, "Fantasma"));
		expect(ghosts).toEqual([]);
		expect(after).toEqual([]);
	});

	it("a refused change sends nothing", async () => {
		const w = await world();
		plug(w);
		await rejection(
			updateMember(w.ctx, as(w.bob.id), w.ws.id, w.other.id, { role: "admin" }),
		);
		expect(seen.get(w)).toEqual([]);
	});

	it("nothing changed, nothing sent: same role, already disabled, already admin", async () => {
		const w = await world();
		plug(w);
		await updateMember(w.ctx, w.admin, w.ws.id, w.other.id, { role: "member" });
		await setInstanceAdmin(w.ctx, w.admin, w.ana.id, { isInstanceAdmin: true });
		await setProjectArchived(w.ctx, w.admin, w.project.id, false);
		await updateWorkspace(w.ctx, w.admin, w.ws.id, { mcpAllowDelete: false });
		expect(seen.get(w)).toEqual([]);
	});
});
