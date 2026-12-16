import { describe, expect, it } from "vitest";
import type { Actor } from "./ctx";
import * as core from "./index";
import {
	makeNotification,
	seedInvitation,
	seedLabel,
	seedMembership,
	seedTeam,
	seedUser,
} from "./testing/fixtures";
import { pngImage } from "./testing/images";
import { byteStream } from "./testing/importFixtures";
import { rejection, setupTasks } from "./testing/taskFixtures";

/**
 * The writers sweep: every exported service that writes, called by the most
 * powerful person (an administrator of the installation) through a read token
 * and through a write token of the workspace. A read token never writes; a
 * write token only does member-level work. A new exported function must be
 * classified here (writer, or not a writer) or this file fails.
 */

const REFUSED = ["forbidden", "not_found", "unauthenticated"];

async function world() {
	const w = await setupTasks();
	const { ctx, ana, bob, ws, project, status } = w;
	const admin: Actor = {
		kind: "user",
		userId: ana.id,
		via: "web",
		sessionId: "s1",
	};
	const t1 = await core.createTask(ctx, admin, {
		projectId: project.id,
		title: "One",
		statusId: status("Por hacer").id,
	});
	const t2 = await core.createTask(ctx, admin, {
		projectId: project.id,
		title: "Two",
		statusId: status("Por hacer").id,
	});
	const label = await seedLabel(ctx, { workspaceId: ws.id });
	const team = await seedTeam(ctx, { workspaceId: ws.id, memberIds: [bob.id] });
	const comment = await core.createComment(ctx, admin, t1.id, {
		body: "hello",
	});
	const attachment = await core.addAttachment(
		ctx,
		admin,
		t1.id,
		{ name: "a.txt", contentType: "text/plain" },
		new Uint8Array([1]),
	);
	const relation = await core.addRelation(ctx, admin, t1.id, {
		type: "relates",
		taskId: t2.id,
	});
	const extra = await core.createStatus(ctx, admin, project.id, {
		name: "Extra",
		category: "started",
		color: "red",
	});
	const field = await core.createCustomField(ctx, admin, project.id, {
		name: "Client",
		kind: "text",
	});
	const template = await core.createTemplate(ctx, admin, project.id, {
		name: "Template",
		body: {
			type: "task",
			title: "",
			description: "",
			priority: "none",
			labelIds: [],
			assigneeIds: [],
			estimate: null,
			fields: {},
			subtasks: [],
		},
	});
	const cycle = await core.createCycle(
		ctx,
		admin,
		project.id,
		{ startDate: "2026-11-16", endDate: "2026-11-29" },
		{ today: "2026-11-16" },
	);
	const milestone = await core.createMilestone(ctx, admin, ws.id, {
		name: "Beta",
	});
	const view = await core.createView(ctx, admin, {
		workspaceId: ws.id,
		projectId: null,
		name: "Vista",
		shared: false,
		config: {
			layout: "list",
			filter: { conditions: [] },
			sort: { field: "rank", dir: "asc" },
			groupBy: "none",
		},
	});
	const invitation = await seedInvitation(ctx, {
		workspaceId: ws.id,
		createdBy: ana.id,
	});
	const agent = await core.createAgent(ctx, admin, {
		workspaceId: ws.id,
		name: "Bot",
	});
	const agentToken = await core.createAgentToken(ctx, admin, agent.id, {
		workspaceId: ws.id,
		name: "t",
		scope: "read",
		projectIds: null,
		expiresInDays: 7,
	});
	const apiToken = await core.createToken(ctx, admin, ws.id, {
		workspaceId: ws.id,
		name: "mine",
		scope: "read",
		projectIds: null,
		expiresInDays: 7,
	});
	await makeNotification(ctx, {
		userId: ana.id,
		workspaceId: ws.id,
		taskId: t1.id,
	});
	const other = await seedUser(ctx, { name: "Another" });
	await seedMembership(ctx, { workspaceId: ws.id, userId: other.id });
	const webhook = await core.createWebhook(ctx, admin, ws.id, {
		url: "https://hooks.example.com/ocicat",
		events: ["task.created"],
	});
	const delivery = await core.pingWebhook(ctx, admin, webhook.webhook.id);
	const github = await core.createGithubIntegration(ctx, admin, ws.id, {
		label: "acme/web",
	});
	const upload = await core.uploadImport(
		ctx,
		admin,
		ws.id,
		{ source: "jira", fileName: "x.csv" },
		byteStream("Summary,Issue key,Status\nOne,IMP-1,To Do\n"),
	);
	await core.readImportFile(ctx, upload.id);
	const token = (scope: "read" | "write"): Actor => ({
		kind: "user",
		userId: ana.id,
		via: "api",
		token: {
			id: "tok",
			workspaceId: ws.id,
			scope,
			projectIds: null,
			clientName: null,
		},
	});
	return {
		...w,
		t1,
		t2,
		label,
		team,
		comment,
		attachment,
		relation,
		extra,
		field,
		template,
		cycle,
		milestone,
		view,
		invitation,
		agent,
		agentToken,
		apiToken,
		other,
		webhook: webhook.webhook,
		delivery,
		github: github.integration,
		upload,
		token,
	};
}
type World = Awaited<ReturnType<typeof world>>;
type Call = (w: World, a: Actor) => Promise<unknown>;

const PNG = pngImage();

/** name -> [call, whether a write token may do it]. */
const WRITERS: Record<string, [Call, boolean]> = {
	acceptInvitation: [
		(w, a) =>
			core.acceptInvitation(w.ctx, a, "invite-token", {
				name: "X",
				password: "correct horse battery",
			} as never),
		false,
	],
	addAttachment: [
		(w, a) =>
			core.addAttachment(
				w.ctx,
				a,
				w.t1.id,
				{ name: "b.txt", contentType: "text/plain" },
				new Uint8Array([2]),
			),
		true,
	],
	addAttachmentStream: [
		(w, a) =>
			core.addAttachmentStream(
				w.ctx,
				a,
				w.t1.id,
				{ name: "c.txt", contentType: "text/plain" },
				new ReadableStream<Uint8Array>({
					start(c) {
						c.enqueue(new Uint8Array([3]));
						c.close();
					},
				}),
			),
		true,
	],
	setBoardBackgroundImage: [
		(w, a) =>
			core.setBoardBackgroundImage(
				w.ctx,
				a,
				w.project.id,
				{ contentType: "image/png" },
				new ReadableStream<Uint8Array>({
					start(c) {
						c.enqueue(PNG);
						c.close();
					},
				}),
			),
		false,
	],
	clearBoardBackground: [
		(w, a) => core.clearBoardBackground(w.ctx, a, w.project.id),
		false,
	],
	createPublicLink: [
		(w, a) => core.createPublicLink(w.ctx, a, w.project.id),
		false,
	],
	revokePublicLink: [
		(w, a) => core.revokePublicLink(w.ctx, a, w.project.id),
		false,
	],
	addBrandAsset: [
		(w, a) => core.addBrandAsset(w.ctx, a, { workspaceId: null }, PNG),
		false,
	],
	addRelation: [
		(w, a) =>
			core.addRelation(w.ctx, a, w.t2.id, { type: "blocks", taskId: w.t1.id }),
		true,
	],
	addTeamMember: [
		(w, a) => core.addTeamMember(w.ctx, a, w.team.id, w.other.id),
		false,
	],
	changePassword: [
		(w, a) =>
			core.changePassword(w.ctx, a, {
				currentPassword: "correct horse battery",
				newPassword: "another horse battery",
			}),
		false,
	],
	claimTask: [
		(w, a) =>
			core.claimTask(w.ctx, a, `PUL-${w.t1.number}`, { workspace: w.ws.id }),
		true,
	],
	claimWorkspaceAdmin: [
		(w, a) => core.claimWorkspaceAdmin(w.ctx, a, w.ws.id),
		false,
	],
	createAgent: [
		(w, a) =>
			core.createAgent(w.ctx, a, { workspaceId: w.ws.id, name: "Other" }),
		false,
	],
	createAgentToken: [
		(w, a) =>
			core.createAgentToken(w.ctx, a, w.agent.id, {
				workspaceId: w.ws.id,
				name: "t2",
				scope: "read",
				projectIds: null,
				expiresInDays: 7,
			}),
		false,
	],
	createComment: [
		(w, a) => core.createComment(w.ctx, a, w.t1.id, { body: "another" }),
		true,
	],
	createCustomField: [
		(w, a) =>
			core.createCustomField(w.ctx, a, w.project.id, {
				name: "Hours",
				kind: "number",
			}),
		false,
	],
	createInvitation: [
		(w, a) =>
			core.createInvitation(w.ctx, a, w.ws.id, { role: "member", teamIds: [] }),
		false,
	],
	createLabel: [
		(w, a) =>
			core.createLabel(w.ctx, a, w.ws.id, { name: "new", color: "red" }),
		true,
	],
	createMemberPasswordResetLink: [
		(w, a) => core.createMemberPasswordResetLink(w.ctx, a, w.ws.id, w.bob.id),
		false,
	],
	createProject: [
		(w, a) => core.createProject(w.ctx, a, w.ws.id, { name: "New" }),
		true,
	],
	createStatus: [
		(w, a) =>
			core.createStatus(w.ctx, a, w.project.id, {
				name: "N",
				category: "started",
				color: "red",
			}),
		false,
	],
	createTask: [
		(w, a) =>
			core.createTask(w.ctx, a, { projectId: w.project.id, title: "New" }),
		true,
	],
	createTasks: [
		(w, a) =>
			core.createTasks(w.ctx, a, [{ projectId: w.project.id, title: "Lote" }]),
		true,
	],
	createCycle: [
		(w, a) =>
			core.createCycle(
				w.ctx,
				a,
				w.project.id,
				{ startDate: "2026-12-07", endDate: "2026-12-20" },
				{ today: "2026-11-16" },
			),
		true,
	],
	createMilestone: [
		(w, a) => core.createMilestone(w.ctx, a, w.ws.id, { name: "GA" }),
		true,
	],
	createTemplate: [
		(w, a) =>
			core.createTemplate(w.ctx, a, w.project.id, {
				name: "Another",
				body: {
					type: "task",
					title: "",
					description: "",
					priority: "none",
					labelIds: [],
					assigneeIds: [],
					estimate: null,
					fields: {},
					subtasks: ["One"],
				},
			}),
		true,
	],
	createTeam: [
		(w, a) => core.createTeam(w.ctx, a, w.ws.id, { name: "Team 2" }),
		false,
	],
	createToken: [
		(w, a) =>
			core.createToken(w.ctx, a, w.ws.id, {
				workspaceId: w.ws.id,
				name: "n",
				scope: "write",
				projectIds: null,
				expiresInDays: 7,
			}),
		false,
	],
	createUserResetLink: [
		(w, a) => core.createUserResetLink(w.ctx, a, w.bob.id),
		false,
	],
	createView: [
		(w, a) =>
			core.createView(w.ctx, a, {
				workspaceId: w.ws.id,
				projectId: null,
				name: "V2",
				shared: false,
				config: {
					layout: "list",
					filter: { conditions: [] },
					sort: { field: "rank", dir: "asc" },
					groupBy: "none",
				},
			}),
		true,
	],
	createWorkspace: [
		(w, a) => core.createWorkspace(w.ctx, a, { name: "Other space" }),
		false,
	],
	deleteAttachment: [
		(w, a) => core.deleteAttachment(w.ctx, a, w.attachment.id),
		true,
	],
	deleteComment: [(w, a) => core.deleteComment(w.ctx, a, w.comment.id), true],
	deleteCustomField: [
		(w, a) => core.deleteCustomField(w.ctx, a, w.field.id),
		false,
	],
	deleteLabel: [(w, a) => core.deleteLabel(w.ctx, a, w.label.id), true],
	deleteStatus: [
		(w, a) =>
			core.deleteStatus(w.ctx, a, w.extra.id, {
				replacementStatusId: w.status("Por hacer").id,
			}),
		false,
	],
	deleteTask: [(w, a) => core.deleteTask(w.ctx, a, w.t1.id), false],
	deleteTeam: [(w, a) => core.deleteTeam(w.ctx, a, w.team.id), false],
	deleteMilestone: [
		(w, a) => core.deleteMilestone(w.ctx, a, w.milestone.id),
		true,
	],
	deleteCycle: [(w, a) => core.deleteCycle(w.ctx, a, w.cycle.id), true],
	closeCycle: [
		(w, a) => core.closeCycle(w.ctx, a, w.cycle.id, { today: "2026-11-16" }),
		true,
	],
	deleteTemplate: [
		(w, a) => core.deleteTemplate(w.ctx, a, w.template.id),
		true,
	],
	deleteView: [(w, a) => core.deleteView(w.ctx, a, w.view.id), true],
	disableAgent: [(w, a) => core.disableAgent(w.ctx, a, w.agent.id), false],
	enableAgent: [(w, a) => core.enableAgent(w.ctx, a, w.agent.id), false],
	leaveWorkspace: [(w, a) => core.leaveWorkspace(w.ctx, a, w.ws.id), false],
	markNotifications: [
		(w, a) => core.markNotifications(w.ctx, a, w.ws.id, { all: true }),
		true,
	],
	moveCustomField: [
		(w, a) =>
			core.moveCustomField(w.ctx, a, w.field.id, { afterFieldId: null }),
		false,
	],
	moveStatus: [
		(w, a) => core.moveStatus(w.ctx, a, w.extra.id, { afterStatusId: null }),
		false,
	],
	moveTask: [(w, a) => core.moveTask(w.ctx, a, w.t1.id, { atEnd: true }), true],
	releaseClaim: [
		(w, a) =>
			core.releaseClaim(w.ctx, a, `PUL-${w.t1.number}`, { workspace: w.ws.id }),
		true,
	],
	removeMember: [
		(w, a) => core.removeMember(w.ctx, a, w.ws.id, w.other.id),
		false,
	],
	removeRelation: [
		(w, a) => core.removeRelation(w.ctx, a, w.relation.id),
		true,
	],
	removeTeamMember: [
		(w, a) => core.removeTeamMember(w.ctx, a, w.team.id, w.bob.id),
		false,
	],
	restoreTask: [(w, a) => core.restoreTask(w.ctx, a, w.t1.id), true],
	revokeAgentToken: [
		(w, a) => core.revokeAgentToken(w.ctx, a, w.agent.id, w.agentToken.id),
		false,
	],
	revokeInvitation: [
		(w, a) => core.revokeInvitation(w.ctx, a, w.invitation.id),
		false,
	],
	revokeToken: [(w, a) => core.revokeToken(w.ctx, a, w.apiToken.id), false],
	setAgentInstructions: [
		(w, a) => core.setAgentInstructions(w.ctx, a, w.project.id, "hello"),
		false,
	],
	setAgentWebhook: [
		(w, a) => core.setAgentWebhook(w.ctx, a, w.agent.id, { url: null }),
		false,
	],
	setInstanceAdmin: [
		(w, a) =>
			core.setInstanceAdmin(w.ctx, a, w.bob.id, { isInstanceAdmin: true }),
		false,
	],
	setProjectAccess: [
		(w, a) =>
			core.setProjectAccess(w.ctx, a, w.project.id, {
				visibility: "workspace",
				teamIds: [],
				memberIds: [],
			}),
		false,
	],
	setProjectArchived: [
		(w, a) => core.setProjectArchived(w.ctx, a, w.project.id, true),
		false,
	],
	setReaction: [
		(w, a) => core.setReaction(w.ctx, a, w.comment.id, "+1", true),
		true,
	],
	setUserDisabled: [
		(w, a) => core.setUserDisabled(w.ctx, a, w.bob.id, true),
		false,
	],
	undo: [(w, a) => core.undo(w.ctx, a, { eventId: "nope" }), true],
	undoEvent: [(w, a) => core.undoEvent(w.ctx, a, "nope"), true],
	undoSession: [(w, a) => core.undoSession(w.ctx, a, "nope"), true],
	updateAgent: [
		(w, a) => core.updateAgent(w.ctx, a, w.agent.id, { name: "New" }),
		false,
	],
	updateComment: [
		(w, a) => core.updateComment(w.ctx, a, w.comment.id, { body: "edited" }),
		true,
	],
	updateInstanceAppearance: [
		(w, a) => core.updateInstanceAppearance(w.ctx, a, { accent: "#112233" }),
		false,
	],
	saveLicenseKey: [
		(w, a) =>
			core.saveLicenseKey(w.ctx, a, { key: "OCICAT1.x.y", edition: "pro" }),
		false,
	],
	clearLicenseKey: [(w, a) => core.clearLicenseKey(w.ctx, a), false],
	recordModuleChange: [
		(w, a) =>
			core.recordModuleChange(w.ctx, a, {
				change: "module_removed",
				moduleId: "sample",
				moduleVersion: "1.0.0",
			}),
		false,
	],
	updateSmtpSettings: [
		(w, a) =>
			core.updateSmtpSettings(w.ctx, a, {
				host: "smtp.x.com",
				port: 587,
				security: "starttls",
				fromAddress: "no-reply@x.com",
			}),
		false,
	],
	// Sends mail from the installation: administering, never with a token.
	sendTestMail: [(w, a) => core.sendTestMail(w.ctx, a), false],
	requestEmailVerification: [
		(w, a) => core.requestEmailVerification(w.ctx, a),
		false,
	],
	// Following is the person's own choice: never with a token.
	setSubscription: [
		(w, a) =>
			core.setSubscription(w.ctx, a, { type: "task", id: w.t1.id }, true),
		false,
	],
	updateLabel: [
		(w, a) => core.updateLabel(w.ctx, a, w.label.id, { name: "other" }),
		true,
	],
	updateMilestone: [
		(w, a) => core.updateMilestone(w.ctx, a, w.milestone.id, { name: "Other" }),
		true,
	],
	updateCycle: [
		(w, a) =>
			core.updateCycle(
				w.ctx,
				a,
				w.cycle.id,
				{ name: "Other" },
				{ today: "2026-11-16" },
			),
		true,
	],
	updateCustomField: [
		(w, a) => core.updateCustomField(w.ctx, a, w.field.id, { name: "Other" }),
		false,
	],
	updateMember: [
		(w, a) =>
			core.updateMember(w.ctx, a, w.ws.id, w.other.id, { role: "guest" }),
		false,
	],
	updateProfile: [
		(w, a) => core.updateProfile(w.ctx, a, { name: "New name" }),
		false,
	],
	updateProject: [
		(w, a) =>
			core.updateProject(w.ctx, a, w.project.id, { name: "Renombrado" }),
		false,
	],
	updateStatus: [
		(w, a) => core.updateStatus(w.ctx, a, w.extra.id, { name: "Other" }),
		false,
	],
	updateTemplate: [
		(w, a) => core.updateTemplate(w.ctx, a, w.template.id, { name: "New" }),
		true,
	],
	updateTask: [
		(w, a) => core.updateTask(w.ctx, a, w.t1.id, { title: "Changed" }),
		true,
	],
	updateTasks: [
		(w, a) =>
			core.updateTasks(
				w.ctx,
				a,
				[`PUL-${w.t1.number}`],
				{ title: "Lote" },
				{ workspace: w.ws.id },
			),
		true,
	],
	updateTeam: [
		(w, a) => core.updateTeam(w.ctx, a, w.team.id, { name: "Renombrado" }),
		false,
	],
	updateView: [
		(w, a) => core.updateView(w.ctx, a, w.view.id, { name: "V3" }),
		true,
	],
	liftTokenWriteGuard: [
		(w, a) => core.liftTokenWriteGuard(w.ctx, a, w.ws.id),
		false,
	],
	updateWorkspace: [
		(w, a) => core.updateWorkspace(w.ctx, a, w.ws.id, { name: "New" }),
		false,
	],
	updateWorkspaceAppearance: [
		(w, a) =>
			core.updateWorkspaceAppearance(w.ctx, a, w.ws.id, { accent: "#112233" }),
		false,
	],
	logout: [(w, a) => core.logout(w.ctx, a), false],
	createWebhook: [
		(w, a) =>
			core.createWebhook(w.ctx, a, w.ws.id, {
				url: "https://hooks.example.com/other",
				events: ["task.updated"],
			}),
		false,
	],
	updateWebhook: [
		(w, a) => core.updateWebhook(w.ctx, a, w.webhook.id, { active: false }),
		false,
	],
	deleteWebhook: [(w, a) => core.deleteWebhook(w.ctx, a, w.webhook.id), false],
	pingWebhook: [(w, a) => core.pingWebhook(w.ctx, a, w.webhook.id), false],
	redeliver: [(w, a) => core.redeliver(w.ctx, a, w.delivery), false],
	createGithubIntegration: [
		(w, a) =>
			core.createGithubIntegration(w.ctx, a, w.ws.id, { label: "acme/api" }),
		false,
	],
	updateGithubIntegration: [
		(w, a) =>
			core.updateGithubIntegration(w.ctx, a, w.github.id, {
				moveOnOpen: false,
			}),
		false,
	],
	deleteGithubIntegration: [
		(w, a) => core.deleteGithubIntegration(w.ctx, a, w.github.id),
		false,
	],
	rotateGithubSecret: [
		(w, a) => core.rotateGithubSecret(w.ctx, a, w.github.id),
		false,
	],
	uploadImport: [
		(w, a) =>
			core.uploadImport(
				w.ctx,
				a,
				w.ws.id,
				{ source: "jira", fileName: "y.csv" },
				byteStream("Summary,Issue key,Status\nTwo,IMP-2,To Do\n"),
			),
		false,
	],
	startImport: [
		(w, a) =>
			core.startImport(w.ctx, a, w.upload.id, {
				projects: [{ externalId: "IMP", key: "IMP", name: "Imported" }],
			}),
		false,
	],
	cancelImport: [(w, a) => core.cancelImport(w.ctx, a, w.upload.id), false],
};

/**
 * Exported functions that do not write on behalf of a person: reads, mappers,
 * pure helpers, system sweeps and internals called only by other services.
 * Anything not named here or in WRITERS fails the completeness test.
 */
const NOT_WRITERS = new Set(
	"removeFile toBackgroundDTO toProjectDetail OAuthError countsAgainstCap actorIdOf actorVia agentColor allWorkspaceIds announce announceAccessOf announceFewTasks announceMember announceTaskIds announceTeamProjects assertAssignable assertCan assertCanAttach assertLabelsInWorkspace assertNoToken assertTokenMayWrite assertValidEpic assertValidParent cycleNotFound cycleProgress cycleState getCycle listCycles loadCycleFor progressOf progressOfCycle progressOfMilestones progressOfEpics listRoadmap findBlockPath milestoneNotFound canSeeMilestones assertMilestoneAccess loadMilestoneFor listMilestones getMilestone toCycleDTO applyFieldValues can classifyAddress commentsEvent findDeletedTask communityPolicy completedAtFor createAccessMemo accessMemos createTaskAccess createAudience createPresence eventOrigin groupEvent isLive isLiveEpic knownMigrationTags labelRemovedEvent loadFieldDTOs loadFieldFor loadLiveInvitation loadProjectFor loadStatusDTOs loadTaskAttachments loadTaskFor loadTokenById loadTokenByPrefix maskEmail material newOrderedId parseAddress parseTeamIds priorityIndex projectEvent projectNotFound projectResource queueLiveEvent rankAfter rankAtEnd readableProjectIds readableProjects readFieldValues recordEvents recordTaskEvents releaseClaims releaseClaimsIfClosing resolveProject resolveRefs resolveTask resolveTaskAnyRef resolveWorkspace runTx softDeleteLoaded statusEvent taskEvent taskFollowerIds projectFollowerIds autoFollow taskNotFound taskRef toAttachmentDTO toCommentDTOs toInvitationDTO toLabelDTO toMeUserDTO toMemberDTO toProjectBriefDTO toProjectDTO toTaskDetail toTaskEventDTO toTaskRefs toTaskSummaries toTeamDTO toTokenDTO toUserDTO toWorkspaceDTO tokenStillValid valueOfRow workspaceIdsOfUser planFieldValues unassignable templateSubtaskTitles templateDefaults workspaceNotFound writeFieldValue writeFieldValuesSet activeClaims withClaims migrate pendingMigrations requireUser requireSession escapeHtml mailReady scrubMailError renderMail renderBrandedMail loadMailBrand enqueueNotice enqueueDigest storedSmtpSettings sendMailWithin mailLocale queueNotice queueNotices notifyPrefsOf wantsMail mergeNotifyPrefs zonedClock liveNotices noticeItem projectReader newWebhookSecret webhookEventsOf emitWebhookEvents queueTaskWebhooks toWebhookDeliveryDTO changeStatusInTx toTaskLinkDTO loadTaskLinks toImportJobDTO assertCanImport importEvent asDb dialectOf preparingShort importChunkSizes queueAfterCommit afterCommitIdle savepoint emptyHooks recordAdminEvent announceExt appNameOf defaultInstallationName setTokenWriteGuard tokenWritesPaused tokenWritesPausedError readTokenWriteGuard guardOf guardAway pauseReaches".split(
		" ",
	),
);

/** Reads, public lookups, and writers with no actor or called only by the server or a job. */
const OTHER = new Set(
	"addMemberFromInvitation authenticateToken currentTokenActor checkClientRedirect confirmPasswordReset countFieldUsage countTasks createAuthorizeRequest createNotifications createPasswordResetLink createSession createUserFromInvitation decideAuthorization exchangeAuthorizationCode getAttachmentContent getBoardBackground getBrandAsset getContext getInstance getInstanceAppearance getInstanceTheme getManagedAgent getMe getProject getProjectAccess getTask getTaskById getWeekStartsOn getWorkspace getWorkspaceAppearance getWorkspaceTheme issueToken listActivity listAgentSessions listAgentTokens listUnattributedAgentTokens listAgents listCustomFields listDependencies listDueDeliveries listInstanceUsers listInstanceWorkspaces listInvitations listLabels listMembers listNotifications listProjectPeople listProjects listRecentComments listStatuses listTasks listTemplates getTemplate listTeams listTokens listViews listWorkspaces login loginWithProvider myQueue notifyTaskUpdates notifyCreated notifyComment notifyStatusChange pauseAllWebhooks pauseWebhook previewInvitation purgeDeletedTasks purgeDeliveries purgeExpired purgeNotifications purgeOAuth purgeOrphanFiles purgeUnusedBrandAssets queueAgentWakeups readAuthorizeRequest recordDeliveryResult refreshAccessToken registerClient requestPasswordReset resolveSession signInPerson revokeCredentials dropResetsIssuedBy revokeInvitationsBy revokeTokensIssuedBy revokeOAuthToken revokeUserSessions rollOverCycles searchTasks sessionValid setup touchToken unreadCount takeDue markResult purgeOutbox getSmtpSettings confirmEmailVerification renderNotice issueUnsubscribe confirmUnsubscribe dueDigests buildDigest queueDigests renderDigest listWebhooks listWebhookDeliveries webhookDeliveryById buildWebhookBody listDueEventDeliveries listDueEventWebhooks listDueEventDeliveriesOf loadPendingEventDelivery recordEventDeliveryResult pauseWorkspaceWebhook purgeEventDeliveries listGithubIntegrations githubSecretFor handleGithubEvent getImport listImports readImportFile loadImportBundle failImport nextImportWork isImportReady runImportChunk purgeAbandonedImports exportWorkspaceJson exportProjectJson exportTasksCsv installationId claimInstallationId hasStoredFiles hasPeople migrateExtension readLicenseKey encryptLegacyLicenseKey getPublicLink readPublicBoard".split(
		" ",
	),
);

describe("writers sweep", () => {
	it("classifies every exported function (a new one must be added to a list)", () => {
		const exported = Object.entries(core)
			.filter(([k, v]) => typeof v === "function" && k !== "schema")
			.map(([k]) => k);
		const known = new Set([...Object.keys(WRITERS), ...NOT_WRITERS, ...OTHER]);
		expect(exported.filter((n) => !known.has(n))).toEqual([]);
		expect([...known].filter((n) => !exported.includes(n))).toEqual([]);
	});

	it("includes the three appearance writers", () => {
		for (const n of [
			"updateInstanceAppearance",
			"updateWorkspaceAppearance",
			"addBrandAsset",
		])
			expect(Object.keys(WRITERS)).toContain(n);
	});

	describe.each(Object.entries(WRITERS))("%s", (_name, [call, writeOk]) => {
		it("a read token is refused", async () => {
			const w = await world();
			const err = await rejection(call(w, w.token("read")));
			expect(REFUSED).toContain(err?.code);
		});
		it(
			writeOk
				? "a write token is not refused for being a token"
				: "a write token is refused",
			async () => {
				const w = await world();
				const err = await rejection(call(w, w.token("write")));
				if (writeOk) expect(err?.code).not.toBe("forbidden");
				else expect(REFUSED).toContain(err?.code);
			},
		);
	});
});
