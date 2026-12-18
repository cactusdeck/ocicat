import type {
	AttachmentDTO,
	ColorName,
	CommentDTO,
	CustomFieldDTO,
	FieldValue,
	InstanceDTO,
	InvitationDTO,
	InvitationPreviewDTO,
	LabelDTO,
	MeDTO,
	MemberDTO,
	MeUserDTO,
	NotifyPrefs,
	NotifyPrefsPatch,
	PersonDTO,
	ProjectAccessDTO,
	ProjectBackgroundDTO,
	ProjectDTO,
	ProjectVisibility,
	Role,
	StatusDTO,
	TaskDetailDTO,
	TaskEventDTO,
	TaskSummaryDTO,
	TaskType,
	TeamDTO,
	ThemeDTO,
	UnsubscribeResultDTO,
	UserDTO,
	WorkspaceAppearance,
	WorkspaceDTO,
} from "@ocicat/shared";
import {
	COLOR_NAMES,
	DEFAULT_NOTIFY_PREFS,
	generateKeyBetween,
	suggestProjectKey,
	TASK_TYPES,
	UpdateProfileInput,
	WIP_LIMIT_MAX,
} from "@ocicat/shared";
import { delay, HttpResponse, http } from "msw";
import { activityHandlers } from "./activityHandlers";
import { adminHandlers } from "./adminHandlers";
import {
	agentHandlers,
	type FakeAgent,
	type FakeConsent,
} from "./agentHandlers";
import { appearanceHandlers } from "./appearanceHandlers";
import { backgroundHandlers } from "./backgroundHandlers";
import {
	cycleHandlers,
	cycleProblem,
	cycleSettingsOf,
	type FakeCycle,
} from "./cycleHandlers";
import {
	fieldHandlers,
	planFieldValues,
	valuesOfTask,
	writeFieldValues,
} from "./fieldHandlers";
import {
	makeInstance,
	makeInvitation,
	makeMember,
	makeProject,
	makeStatuses,
	makeTeam,
	makeTheme,
	makeUser,
	makeWorkspace,
} from "./fixtures";
import { type FakeImportJob, importHandlers } from "./importHandlers";
import {
	type FakeGithubIntegration,
	type FakeTaskLink,
	integrationHandlers,
} from "./integrationHandlers";
import {
	type FakeLicense,
	licenseHandlers,
	makeFakeLicense,
} from "./licenseHandlers";
import { type FakeMail, mailHandlers, makeFakeMail } from "./mailHandlers";
import {
	type FakeMilestone,
	milestoneHandlers,
	milestoneProblem,
} from "./milestoneHandlers";
import { type FakeNotice, notificationHandlers } from "./notificationHandlers";
import { type FakePublicLink, publicHandlers } from "./publicHandlers";
import { roadmapHandlers } from "./roadmapHandlers";
import { searchHandlers } from "./searchHandlers";
import {
	autoFollow,
	type FakeSubscription,
	followsProject,
	followsTask,
	subscriptionHandlers,
} from "./subscriptionHandlers";
import {
	epicProblem,
	type FakeRelation,
	liveEpicOf,
	served,
	taskHandlers,
	withWipWarnings,
} from "./taskHandlers";
import { type FakeTemplate, templateHandlers } from "./templateHandlers";
import { themeHandlers } from "./themeHandlers";
import {
	type FakeMcpSession,
	type FakeToken,
	tokenHandlers,
} from "./tokenHandlers";
import { undoHandlers } from "./undoHandlers";
import { type FakeView, viewHandlers } from "./viewHandlers";
import {
	type FakeWebhook,
	type FakeWebhookAnswer,
	type FakeWebhookDelivery,
	webhookHandlers,
} from "./webhookHandlers";

const BASE = "/api/v1";

/** The project actions a detail's `rights` speak of. */
export type ProjectRightAction =
	| "project.comment"
	| "project.write"
	| "project.manage";

/** In-memory stand-in for the server. Typed from the shared DTOs, so it cannot drift from them. */
export interface FakeDb {
	instance: InstanceDTO;
	/** The installation's published theme (its `name` always follows `instance.name`). */
	theme: ThemeDTO;
	/** Themes of the spaces that have their own accent or logos, by workspace id; the rest inherit `theme`. */
	workspaceThemes: Record<string, ThemeDTO>;
	/** What each space chose for itself (null = inherits), by workspace id; `workspaceThemes` is built from it. */
	workspaceAppearance: Record<string, WorkspaceAppearance>;
	/** Logos, favicons and sign-in images uploaded so far, by id, with their owner (null = the installation) and size. */
	brandAssets: Record<
		string,
		{ workspaceId: string | null; size?: number; contentType?: string }
	>;
	/** What `ocicat.json` says about the MCP endpoint. */
	mcp: { url: string; requiresHttps: boolean };
	/** Password per user id. */
	passwords: Record<string, string>;
	/** Notification preferences per user id; absent = the defaults (as the server reads a NULL column). */
	notifyPrefs: Record<string, NotifyPrefs>;
	/** Unused verification links (`/verify-email/:token`): token → user id. */
	verifyTokens: Record<string, string>;
	/** Verification links mailed so far; the next one is `verify-<n+1>`. */
	verifyLinks: number;
	/** Verification links asked for in the current hour, per user id (the 6th is 429). */
	verifyHits: Record<string, number>;
	/** The verification mail fails to go out (the server answers `sent: false`). */
	verifyMailFails: boolean;
	/** Unused unsubscribe links (`/unsubscribe/:token`): token → whose and what they turn off. */
	unsubscribeTokens: Record<
		string,
		{ userId: string; what: UnsubscribeResultDTO["what"] }
	>;
	users: UserDTO[];
	/** Signed-in user id, or null. */
	session: string | null;
	workspaces: WorkspaceDTO[];
	/**
	 * Ids of the workspaces whose token writes are paused while the extension that
	 * set the pause is missing: their admins are told (`tokenWritesPaused`), and
	 * DELETE …/token-write-guard lifts it.
	 */
	writePauses: string[];
	members: Record<string, MemberDTO[]>;
	teams: Record<string, TeamDTO[]>;
	invitations: InvitationDTO[];
	/** Every project of every workspace, archived ones included. */
	projects: ProjectDTO[];
	/** Ids of the projects a signed-in guest was given (guests see nothing else). */
	guestGrants: string[];
	/** Team ids per project id, for restricted projects. */
	projectTeams: Record<string, string[]>;
	/** Direct grants: user ids per project id (the signed-in guest's own grants are in `guestGrants`). */
	projectMembers: Record<string, string[]>;
	/** Statuses of every project; `taskCount` is computed from `tasks` when they are served. */
	statuses: StatusDTO[];
	/** Custom field definitions of every project. */
	customFields: CustomFieldDTO[];
	/** Custom field values by task id, then field id (only the ones with a value). */
	fieldValues: Record<string, Record<string, FieldValue>>;
	/** Task templates of every project, as stored (the routes sanitize them when they are read). */
	templates: FakeTemplate[];
	/** Cycles of every project, as stored (the state is worked out on read, from the caller's `today`). */
	cycles: FakeCycle[];
	/** The cycle options of the projects that changed them (off and two weeks otherwise), by project id. */
	cycleSettings: Record<string, { cyclesEnabled: boolean; cycleWeeks: number }>;
	/** Milestones of every workspace, as stored (the progress is worked out on read, for the caller). */
	milestones: FakeMilestone[];
	/** Every task of every project, deleted ones excluded. */
	tasks: TaskSummaryDTO[];
	/** Tasks that were deleted (and can be restored). */
	deletedTasks: TaskSummaryDTO[];
	/** Relations between tasks, as stored: `from` blocks/relates/duplicates `to`. */
	relations: FakeRelation[];
	/** Saved views of every workspace, as stored. */
	views: FakeView[];
	/** Inbox notices of every person, as stored (the routes show the signed-in person's own). */
	notices: FakeNotice[];
	/** Who follows (or muted) which task or project, as the server's `subscriptions` table. */
	subscriptions: FakeSubscription[];
	attachments: AttachmentDTO[];
	/** Personal tokens of every person, as stored (the routes show the signed-in person's own). */
	tokens: FakeToken[];
	/** Recent MCP sessions of every person (in memory on the real server). */
	mcpSessions: FakeMcpSession[];
	/** Agent members of every workspace, as stored. */
	agents: FakeAgent[];
	/** Project instructions for agents, by project id. */
	agentInstructions: Record<string, string>;
	/** Workspace webhooks (Integraciones → Webhooks) of every workspace, as stored. */
	webhooks: FakeWebhook[];
	/** Every webhook's delivery history, as stored. */
	webhookDeliveries: FakeWebhookDelivery[];
	/** What the receiver answers "Probar" and "Reenviar". */
	webhookAnswer: FakeWebhookAnswer;
	/** GitHub integrations (Integraciones → GitHub) of every workspace, as stored. */
	githubIntegrations: FakeGithubIntegration[];
	/** Pull requests and commits GitHub linked to tasks, as stored. */
	taskLinks: FakeTaskLink[];
	/** Imports (Integraciones → Importar) of every workspace, as stored. */
	imports: FakeImportJob[];
	/** Board backgrounds of the projects that have one, by project id (as clients read them). */
	backgrounds: Record<string, ProjectBackgroundDTO>;
	/** Public read-only links of every project, revoked ones included (Ajustes → Compartir). */
	publicLinks: FakePublicLink[];
	/** User ids a module's policy lets share every project they can read (`project.share`). */
	shareGrants: string[];
	/**
	 * Project actions a module's policy refuses to the signed-in person, by project id: their
	 * details say so (`rights`) and the requests that need them get 403, as from the server.
	 */
	policyDenies: Record<string, ProjectRightAction[]>;
	/** Answer project details as a server from before `rights` did: without them. */
	detailsWithoutRights: boolean;
	/** Board requests counted against the per-IP limits this window: misses (30) and reads (600). */
	publicHits: { miss: number; read: number };
	/** Pending OAuth authorizations by sealed request id. */
	consents: Record<string, FakeConsent>;
	/** What the signed-in person allowed in the consent screen, in order. */
	consentDecisions: {
		workspaceId: string;
		scope: "read" | "write";
		projectIds: string[] | null;
	}[];
	/** Comments of every task (reactions inside), in any order. */
	comments: CommentDTO[];
	/** History events of every task. */
	events: TaskEventDTO[];
	/** Events an undo refuses: the reason the fake answers instead of undoing (event id to reason). */
	undoBlocked: Record<string, "changed_since" | "not_undoable">;
	/** Uploads already counted against the hourly quota of the signed-in person (the server allows 60). */
	uploadHits: number;
	/** Descriptions by task id (summaries carry none). */
	descriptions: Record<string, string>;
	labels: LabelDTO[];
	/** Previous project keys: old key to project id (the server keeps them as aliases). */
	oldKeys: Record<string, string>;
	/** Preview per token; "expired" answers 410. */
	previews: Record<string, InvitationPreviewDTO | "expired">;
	/** When each person last used the app (ms), for the installation people list. */
	lastSeen: Record<string, number>;
	/** Every non-GET request, in order. */
	calls: { method: string; path: string; body: unknown }[];
	nextId: number;
	/** Paths of the GET requests the backend answered, in order. */
	reads: string[];
	/** Milliseconds every team-membership change and every task detail read or edit takes to answer. */
	latency: number;
	/** Milliseconds a task search takes to answer (only searches: counts follow `latency`). */
	searchLatency?: number;
	/** Whether new invitations are emailed. */
	emailed: boolean;
	/** «Administración → Correo»: the environment's and the saved SMTP settings (keep `instance.mail` in step). */
	mail: FakeMail;
	/** «Administración → Licencia»: the status, and the keys and module files the fake accepts. */
	license: FakeLicense;
	/** The token POST /setup needs when `instance.setupTokenRequired` is on. */
	setupToken: string;
	/** Overrides: error answered for `METHOD /path` (path relative to /api/v1). */
	failures: Record<
		string,
		{ status: number; code: string; message: string; details?: unknown }
	>;
}

/** A signed-in admin (Ana) of workspace "acme", with one other member (Beto). */
export function makeDb(over: Partial<FakeDb> = {}): FakeDb {
	const ana = makeUser();
	const beto = makeUser({
		id: "u2",
		name: "Beto Ruiz",
		email: "beto@example.com",
	});
	const ws = makeWorkspace();
	return {
		instance: makeInstance(),
		theme: makeTheme(),
		workspaceThemes: {},
		workspaceAppearance: {},
		brandAssets: {},
		mcp: { url: `${window.location.origin}/mcp`, requiresHttps: false },
		passwords: { u1: "correct-horse-1", u2: "correct-horse-2" },
		notifyPrefs: {},
		verifyTokens: {},
		verifyLinks: 0,
		verifyHits: {},
		verifyMailFails: false,
		unsubscribeTokens: {},
		users: [ana, beto],
		session: "u1",
		workspaces: [ws],
		writePauses: [],
		members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
		teams: { w1: [] },
		invitations: [],
		projects: [
			makeProject(),
			makeProject({
				id: "p2",
				key: "OPS",
				name: "Operations",
				color: "blue",
				icon: "briefcase",
				description: "",
			}),
			makeProject({
				id: "p3",
				key: "OLD",
				name: "Old archive",
				color: "brown",
				icon: "book",
				description: "Already finished",
				archivedAt: 1_700_000_100_000,
			}),
		],
		guestGrants: [],
		projectTeams: {},
		projectMembers: {},
		statuses: [...makeStatuses("p1"), ...makeStatuses("p2")],
		customFields: [],
		fieldValues: {},
		templates: [],
		cycles: [],
		cycleSettings: {},
		milestones: [],
		tasks: [],
		deletedTasks: [],
		relations: [],
		views: [],
		notices: [],
		subscriptions: [],
		attachments: [],
		tokens: [],
		mcpSessions: [],
		agents: [],
		agentInstructions: {},
		webhooks: [],
		webhookDeliveries: [],
		webhookAnswer: { status: 204, durationMs: 87 },
		githubIntegrations: [],
		taskLinks: [],
		imports: [],
		backgrounds: {},
		publicLinks: [],
		shareGrants: [],
		policyDenies: {},
		detailsWithoutRights: false,
		publicHits: { miss: 0, read: 0 },
		consents: {},
		consentDecisions: [],
		comments: [],
		events: [],
		undoBlocked: {},
		uploadHits: 0,
		descriptions: {},
		labels: [],
		oldKeys: {},
		previews: {},
		lastSeen: {},
		calls: [],
		reads: [],
		latency: 0,
		nextId: 100,
		emailed: false,
		mail: makeFakeMail(),
		license: makeFakeLicense(),
		setupToken: "setup-secret",
		failures: {},
		...over,
	};
}

const err = (
	status: number,
	code: string,
	message: string,
	details?: unknown,
) =>
	HttpResponse.json(
		{ error: { code, message, ...(details ? { details } : {}) } },
		{ status },
	);

const NO_CONTENT = () => new HttpResponse(null, { status: 204 });

/** The server's `limits.verifyRequest`: 5 verification links an hour per person. */
const VERIFY_REQUESTS_PER_HOUR = 5;
/** A verification or unsubscribe link that is used, expired or invented: one answer that reveals nothing. */
const invalidLink = () =>
	err(410, "expired", "El enlace no es válido o venció");

export function handlersFor(db: FakeDb) {
	const rec = async (method: string, request: Request) => {
		let body: unknown;
		try {
			body = await request.clone().json();
		} catch {
			body = undefined;
		}
		db.calls.push({
			method,
			path: new URL(request.url).pathname.slice(BASE.length),
			body,
		});
		return body as Record<string, unknown> | undefined;
	};
	const failure = (method: string, path: string) => {
		const f = db.failures[`${method} ${path}`];
		return f ? err(f.status, f.code, f.message, f.details) : null;
	};
	const me = () => db.users.find((u) => u.id === db.session) ?? null;
	/** Whoever has a stored password has one; accounts made by other means do not. */
	const meUser = (user: UserDTO): MeUserDTO => ({
		...user,
		hasPassword: db.passwords[user.id] !== undefined,
		notifyPrefs: db.notifyPrefs[user.id] ?? DEFAULT_NOTIFY_PREFS,
	});
	const unauth = () => err(401, "unauthenticated", "You need to sign in");
	const ws = (ref: string | readonly string[] | undefined) =>
		db.workspaces.find((w) => w.id === ref || w.slug === ref);
	/** Installation admins act as admins of every space, member or not (the server's policy). */
	const roleIn = (wsId: string) =>
		db.members[wsId]?.find((m) => m.user.id === db.session)?.role ??
		(me()?.isInstanceAdmin ? "admin" : undefined);
	const isAdmin = (wsId: string) => roleIn(wsId) === "admin";
	/** `workspace.manage` as the server's policy grants it: an installation admin, whatever the role. */
	const manages = (wsId: string) =>
		isAdmin(wsId) || me()?.isInstanceAdmin === true;
	/** A workspace as the signed-in person reads it: its admins are told about a pause in force. */
	const asSeen = (w: WorkspaceDTO): WorkspaceDTO =>
		db.writePauses.includes(w.id) && manages(w.id)
			? { ...w, tokenWritesPaused: true }
			: w;
	const forbidden = () =>
		err(403, "forbidden", "You do not have permission for that");
	const id = (prefix: string) => `${prefix}${db.nextId++}`;
	const roleOf = (wsId: string, userId: string) =>
		db.members[wsId]?.find((m) => m.user.id === userId)?.role;
	/** Same rules as the server's policy: admins everything, members open projects and their grants, guests only direct grants. */
	const canReadAs = (project: ProjectDTO, userId: string) => {
		if (db.users.find((u) => u.id === userId)?.isInstanceAdmin) return true;
		const role = roleOf(project.workspaceId, userId);
		if (!role) return false;
		if (role === "admin") return true;
		const direct =
			(db.projectMembers[project.id] ?? []).includes(userId) ||
			(userId === db.session && db.guestGrants.includes(project.id));
		if (role === "guest") return direct;
		if (project.visibility === "workspace") return true;
		const viaTeam = (db.projectTeams[project.id] ?? []).some((teamId) =>
			db.teams[project.workspaceId]
				?.find((team) => team.id === teamId)
				?.memberIds.includes(userId),
		);
		return direct || viaTeam;
	};
	const canRead = (project: ProjectDTO) =>
		db.session !== null && canReadAs(project, db.session);
	/** Whether a module's policy (`policyDenies`) refuses the signed-in person this action here. */
	const denied = (project: ProjectDTO, action: ProjectRightAction) =>
		(db.policyDenies[project.id] ?? []).includes(action);
	/** Guests read and comment only; everyone else who can read a project manages it. */
	const canManage = (project: ProjectDTO) =>
		canRead(project) &&
		roleIn(project.workspaceId) !== "guest" &&
		!denied(project, "project.manage");
	/** `project.write`: the same people as `canManage` in Community; a policy may tell them apart. */
	const canWrite = (project: ProjectDTO) =>
		canRead(project) &&
		roleIn(project.workspaceId) !== "guest" &&
		!denied(project, "project.write");
	/** `project.comment`: whoever reads, unless a policy says no. */
	const canComment = (project: ProjectDTO) =>
		canRead(project) && !denied(project, "project.comment");
	/** What the signed-in person may read. */
	const visibleProjects = (wsId: string) =>
		db.projects
			.filter((p) => p.workspaceId === wsId && canRead(p))
			.sort((a, b) => a.name.localeCompare(b.name));
	/**
	 * A project by id for someone who must manage it: 404 when they cannot even read it, 403 when
	 * they can read but not manage (the server's order: permission before existence).
	 */
	const manageable = (
		projectId: string | readonly string[] | undefined,
		opts: { allowArchived?: boolean } = {},
	): { project: ProjectDTO } | { reply: Response } => {
		const project = db.projects.find((p) => p.id === projectId);
		if (!project || !canRead(project))
			return { reply: err(404, "not_found", "No encontramos ese proyecto") };
		if (!canManage(project)) return { reply: forbidden() };
		if (project.archivedAt !== null && !opts.allowArchived)
			return { reply: err(409, "conflict", "El proyecto está archivado") };
		return { project };
	};

	/**
	 * The server's `project.share`: the space's admins (installation admins pass as admins), never a
	 * member or a guest for being one; a module's policy may widen it (`shareGrants`).
	 */
	const canShare = (project: ProjectDTO) =>
		canRead(project) &&
		(roleIn(project.workspaceId) === "admin" ||
			(db.session !== null && db.shareGrants.includes(db.session)));

	/** A project's details as `GET /workspaces/:ws/projects/:ref` answers them. */
	const projectDetail = (project: ProjectDTO) => ({
		...project,
		statuses: statusesOf(project.id),
		agentInstructions: db.agentInstructions[project.id] ?? "",
		...cycleSettingsOf(db, project.id),
		background: db.backgrounds[project.id] ?? null,
		following: followsProject(db, project.id),
		...viewerRights(project),
	});

	/** What the server adds for the viewer: `canShare` and (unless an older server is played) `rights`. */
	const viewerRights = (project: ProjectDTO) => ({
		canShare: canShare(project),
		...(db.detailsWithoutRights
			? {}
			: {
					rights: {
						comment: canComment(project),
						write: canWrite(project),
						manage: canManage(project),
					},
				}),
	});

	/** Every key of the workspace the server would refuse: current ones and retired aliases. */
	const takenKeys = (workspaceId: string): string[] => [
		...db.projects
			.filter((p) => p.workspaceId === workspaceId)
			.map((p) => p.key),
		...Object.entries(db.oldKeys)
			.filter(([, pid]) =>
				db.projects.some((p) => p.id === pid && p.workspaceId === workspaceId),
			)
			.map(([key]) => key),
	];

	/** A project's statuses in position order, with the live task count of each. */
	const statusesOf = (projectId: string): StatusDTO[] =>
		db.statuses
			.filter((x) => x.projectId === projectId)
			.sort((a, b) => (a.position < b.position ? -1 : 1))
			.map((x) => ({
				...x,
				taskCount: db.tasks.filter((task) => task.statusId === x.id).length,
			}));

	const meDto = (): MeDTO | null => {
		const user = me();
		if (!user) return null;
		return {
			user: meUser(user),
			workspaces: db.workspaces.flatMap((workspace) => {
				const role = db.members[workspace.id]?.find(
					(m) => m.user.id === user.id,
				)?.role;
				return role ? [{ workspace: asSeen(workspace), role }] : [];
			}),
		};
	};

	const taskHelpers = {
		err,
		rec,
		failure,
		me,
		unauth,
		forbidden,
		roleIn,
		canRead,
		canManage,
		canWrite,
		canComment,
		id,
		ws,
	};
	return [
		...taskHandlers(db, taskHelpers),
		...fieldHandlers(db, taskHelpers),
		...templateHandlers(db, taskHelpers),
		...cycleHandlers(db, taskHelpers),
		...milestoneHandlers(db, taskHelpers),
		...roadmapHandlers(db, taskHelpers),
		...searchHandlers(db, taskHelpers),
		...viewHandlers(db, taskHelpers),
		...activityHandlers(db, { ...taskHelpers, canReadAs }),
		...notificationHandlers(db, { ...taskHelpers, canReadAs }),
		...subscriptionHandlers(db, taskHelpers),
		...tokenHandlers(db, taskHelpers),
		...agentHandlers(db, taskHelpers),
		...undoHandlers(db, taskHelpers),
		...themeHandlers(db, { err, me, unauth, roleIn, ws }),
		...publicHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			forbidden,
			canRead,
			canShare,
			id,
		}),
		...backgroundHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			canRead,
			manageable: (projectId) => manageable(projectId),
			id,
			detail: projectDetail,
		}),
		...appearanceHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			forbidden,
			roleIn,
			id,
			ws,
		}),
		...adminHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			forbidden,
			id,
			ws,
		}),
		...mailHandlers(db, { err, rec, failure, me, unauth, forbidden }),
		...licenseHandlers(db, { err, failure, me, unauth, forbidden }),
		...webhookHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			forbidden,
			roleIn,
			ws,
		}),
		...integrationHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			forbidden,
			roleIn,
			ws,
		}),
		...importHandlers(db, {
			err,
			rec,
			failure,
			me,
			unauth,
			forbidden,
			roleIn,
			ws,
		}),
		http.get(`${BASE}/instance`, () => {
			db.reads.push("/instance");
			return HttpResponse.json(db.instance);
		}),

		http.post(`${BASE}/setup`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			if (db.instance.setupTokenRequired && b.setupToken !== db.setupToken) {
				return err(
					403,
					"setup_token_required",
					"Para configurar Ocicat usa el enlace que aparece en la consola del servidor",
				);
			}
			const bad = failure("POST", "/setup");
			if (bad) return bad;
			const user = makeUser({
				id: id("u"),
				name: b.name ?? "",
				email: b.email ?? null,
				isInstanceAdmin: true,
				locale: b.locale === "en" ? "en" : "es",
			});
			const workspace = makeWorkspace({
				id: id("w"),
				name: b.workspaceName ?? "",
				slug: (b.workspaceName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-"),
			});
			db.users.push(user);
			db.passwords[user.id] = b.password ?? "";
			db.workspaces.push(workspace);
			db.members[workspace.id] = [makeMember(user, "admin")];
			db.teams[workspace.id] = [];
			db.instance = {
				...db.instance,
				name: b.instanceName ?? "",
				setupDone: true,
				setupTokenRequired: false,
			};
			db.session = user.id;
			return HttpResponse.json({ user, workspace }, { status: 201 });
		}),

		http.post(`${BASE}/auth/login`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			const bad = failure("POST", "/auth/login");
			if (bad) return bad;
			const user = db.users.find(
				(u) => u.email === b.email?.trim().toLowerCase(),
			);
			if (!user || db.passwords[user.id] !== b.password) {
				return err(401, "unauthenticated", "Correo o contraseña incorrectos");
			}
			db.session = user.id;
			return HttpResponse.json(user);
		}),
		http.post(`${BASE}/auth/logout`, async ({ request }) => {
			await rec("POST", request);
			const bad = failure("POST", "/auth/logout");
			if (bad) return bad;
			db.session = null;
			return NO_CONTENT();
		}),
		http.get(`${BASE}/auth/me`, () => {
			const dto = meDto();
			return dto ? HttpResponse.json(dto) : unauth();
		}),
		http.patch(`${BASE}/auth/me`, async ({ request }) => {
			const body = await rec("PATCH", request);
			const user = me();
			if (!user) return unauth();
			const bad = failure("PATCH", "/auth/me");
			if (bad) return bad;
			// Like core's `parseInput`: the first issue names the field (and the valid values, if a closed list).
			const parsed = UpdateProfileInput.safeParse(body);
			if (!parsed.success) {
				const issues = parsed.error.issues.map((i) => ({
					field: i.path.map(String).join("."),
					path: i.path.map(String),
					message: i.message,
				}));
				const first = parsed.error.issues[0];
				const field = issues[0]?.field ?? "";
				const valid =
					first && "values" in first ? (first.values as unknown[]) : undefined;
				return err(
					422,
					"validation",
					`Valor no válido${field ? ` en «${field}»` : ""}: ${first?.message ?? ""}`.trim(),
					{ field, issues, ...(valid ? { valid: [...valid] } : {}) },
				);
			}
			const {
				notifyPrefs: prefs,
				...b
			}: { notifyPrefs?: NotifyPrefsPatch } & Partial<UserDTO> =
				Object.fromEntries(
					Object.entries(parsed.data).filter(([, v]) => v !== undefined),
				);
			// Like the server: the change is laid over what is saved.
			if (prefs) {
				const saved = db.notifyPrefs[user.id] ?? DEFAULT_NOTIFY_PREFS;
				db.notifyPrefs[user.id] = {
					email: { ...saved.email, ...prefs.email },
					digest: { ...saved.digest, ...prefs.digest },
				};
			}
			const next = { ...user, ...b };
			db.users = db.users.map((u) => (u.id === user.id ? next : u));
			for (const list of Object.values(db.members)) {
				for (const m of list) if (m.user.id === user.id) m.user = next;
			}
			return HttpResponse.json(meUser(next));
		}),
		http.post(`${BASE}/auth/password`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			const user = me();
			if (!user) return unauth();
			const bad = failure("POST", "/auth/password");
			if (bad) return bad;
			if (db.passwords[user.id] !== b.currentPassword) {
				return err(422, "validation", "La contraseña actual no es correcta", {
					field: "currentPassword",
				});
			}
			db.passwords[user.id] = b.newPassword ?? "";
			return NO_CONTENT();
		}),
		http.post(`${BASE}/auth/password-reset/request`, async ({ request }) => {
			await rec("POST", request);
			return failure("POST", "/auth/password-reset/request") ?? NO_CONTENT();
		}),
		http.post(`${BASE}/auth/password-reset/confirm`, async ({ request }) => {
			const b = (await rec("POST", request)) as Record<string, string>;
			const bad = failure("POST", "/auth/password-reset/confirm");
			if (bad) return bad;
			if (b.token === "dead")
				return err(410, "expired", "Este enlace ya no sirve");
			return NO_CONTENT();
		}),

		// Copied from `routes/emailVerification.ts` + core's `emailVerification.ts`.
		http.post(`${BASE}/auth/me/verify-email`, async ({ request }) => {
			const user = me();
			if (!user) return unauth();
			const hits = db.verifyHits[user.id] ?? 0;
			if (hits >= VERIFY_REQUESTS_PER_HOUR)
				return err(
					429,
					"rate_limited",
					"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					{ retryAfterSeconds: 3600 },
				);
			db.verifyHits[user.id] = hits + 1;
			await rec("POST", request);
			const bad = failure("POST", "/auth/me/verify-email");
			if (bad) return bad;
			if (user.kind !== "person" || !user.email || user.emailVerified)
				return HttpResponse.json({ sent: false });
			if (!db.instance.mail) return HttpResponse.json({ sent: false });
			// Asking again replaces the earlier link.
			for (const [token, owner] of Object.entries(db.verifyTokens))
				if (owner === user.id) delete db.verifyTokens[token];
			db.verifyTokens[`verify-${++db.verifyLinks}`] = user.id;
			return HttpResponse.json({ sent: !db.verifyMailFails });
		}),
		http.post(`${BASE}/auth/verify-email`, async ({ request }) => {
			const b = await rec("POST", request);
			const bad = failure("POST", "/auth/verify-email");
			if (bad) return bad;
			const token = typeof b?.token === "string" ? b.token : "";
			const owner = db.verifyTokens[token];
			const user = db.users.find((u) => u.id === owner);
			if (!user || user.disabled) return invalidLink();
			for (const [t, o] of Object.entries(db.verifyTokens))
				if (o === user.id) delete db.verifyTokens[t];
			db.users = db.users.map((u) =>
				u.id === user.id ? { ...u, emailVerified: true } : u,
			);
			return HttpResponse.json({ ok: true });
		}),
		// Copied from `routes/unsubscribe.ts` + core's `unsubscribe.ts`: no session, no Origin check.
		http.post(`${BASE}/unsubscribe/:token`, async ({ request, params }) => {
			await rec("POST", request);
			const token = String(params.token);
			const bad = failure("POST", `/unsubscribe/${token}`);
			if (bad) return bad;
			const link = db.unsubscribeTokens[token];
			const user = link && db.users.find((u) => u.id === link.userId);
			if (!link || !user || user.disabled) return invalidLink();
			delete db.unsubscribeTokens[token];
			const saved = db.notifyPrefs[user.id] ?? DEFAULT_NOTIFY_PREFS;
			db.notifyPrefs[user.id] =
				link.what === "digest"
					? { ...saved, digest: { ...saved.digest, enabled: false } }
					: {
							...saved,
							email: {
								...saved.email,
								...Object.fromEntries(link.what.map((k) => [k, false])),
							},
						};
			return HttpResponse.json({ what: link.what });
		}),

		http.get(`${BASE}/workspaces/:ws`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			return w && roleIn(w.id)
				? HttpResponse.json(asSeen(w))
				: err(404, "not_found", "No encontrado");
		}),
		http.patch(`${BASE}/workspaces/:ws`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as Partial<WorkspaceDTO>;
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (!isAdmin(w.id)) return forbidden();
			const bad = failure("PATCH", `/workspaces/${w.id}`);
			if (bad) return bad;
			Object.assign(w, b);
			return HttpResponse.json(asSeen(w));
		}),
		// Settings → Agents & MCP, "Resume" (409 while the extension is active: a `failures` entry).
		http.delete(
			`${BASE}/workspaces/:ws/token-write-guard`,
			async ({ request, params }) => {
				await rec("DELETE", request);
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!manages(w.id)) return forbidden();
				const bad = failure("DELETE", `/workspaces/${w.id}/token-write-guard`);
				if (bad) return bad;
				db.writePauses = db.writePauses.filter((id) => id !== w.id);
				return NO_CONTENT();
			},
		),

		http.get(`${BASE}/workspaces/:ws/members`, ({ params }) => {
			db.reads.push(`/workspaces/${params.ws}/members`);
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			// The server gives guests only `workspace.read`.
			if (roleIn(w.id) === "guest") return forbidden();
			return (
				failure("GET", `/workspaces/${w.id}/members`) ??
				HttpResponse.json(db.members[w.id] ?? [])
			);
		}),
		http.patch(
			`${BASE}/workspaces/:ws/members/:userId`,
			async ({ request, params }) => {
				const b = (await rec("PATCH", request)) as { role: Role };
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!isAdmin(w.id)) return forbidden();
				const list = db.members[w.id] ?? [];
				const m = list.find((x) => x.user.id === params.userId);
				if (!m) return err(404, "not_found", "No encontrado");
				if (
					m.role === "admin" &&
					b.role !== "admin" &&
					list.filter((x) => x.role === "admin").length === 1
				) {
					return err(
						409,
						"conflict",
						"El espacio necesita al menos un administrador",
					);
				}
				m.role = b.role;
				return HttpResponse.json(m);
			},
		),
		http.delete(
			`${BASE}/workspaces/:ws/members/:userId`,
			async ({ request, params }) => {
				await rec("DELETE", request);
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!isAdmin(w.id)) return forbidden();
				const list = db.members[w.id] ?? [];
				const m = list.find((x) => x.user.id === params.userId);
				if (
					m?.role === "admin" &&
					list.filter((x) => x.role === "admin").length === 1
				) {
					return err(
						409,
						"conflict",
						"El espacio necesita al menos un administrador",
					);
				}
				db.members[w.id] = list.filter((x) => x.user.id !== params.userId);
				return NO_CONTENT();
			},
		),
		http.post(
			`${BASE}/workspaces/:ws/members/:userId/password-reset`,
			async ({ request, params }) => {
				await rec("POST", request);
				if (!me()) return unauth();
				const bad = failure(
					"POST",
					`/workspaces/${params.ws}/members/${params.userId}/password-reset`,
				);
				if (bad) return bad;
				return HttpResponse.json(
					{ url: `http://localhost/reset/tok-${params.userId}` },
					{ status: 201 },
				);
			},
		),

		http.post(`${BASE}/workspaces/:ws/leave`, async ({ request, params }) => {
			await rec("POST", request);
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			const list = db.members[w.id] ?? [];
			const mine = list.find((x) => x.user.id === db.session);
			if (
				mine?.role === "admin" &&
				list.filter((x) => x.role === "admin").length === 1
			) {
				return err(
					409,
					"conflict",
					"El espacio necesita al menos un administrador",
				);
			}
			db.members[w.id] = list.filter((x) => x.user.id !== db.session);
			return NO_CONTENT();
		}),

		http.get(`${BASE}/workspaces/:ws/teams`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (roleIn(w.id) === "guest") return forbidden();
			return (
				failure("GET", `/workspaces/${w.id}/teams`) ??
				HttpResponse.json(db.teams[w.id] ?? [])
			);
		}),
		http.post(`${BASE}/workspaces/:ws/teams`, async ({ request, params }) => {
			const b = (await rec("POST", request)) as { name: string };
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (!isAdmin(w.id)) return forbidden();
			const bad = failure("POST", `/workspaces/${w.id}/teams`);
			if (bad) return bad;
			const team = makeTeam({ id: id("t"), name: b.name, memberIds: [] });
			db.teams[w.id] = [...(db.teams[w.id] ?? []), team];
			return HttpResponse.json(team, { status: 201 });
		}),
		http.patch(`${BASE}/teams/:id`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as { name: string };
			if (!me()) return unauth();
			const team = Object.values(db.teams)
				.flat()
				.find((x) => x.id === params.id);
			if (!team) return err(404, "not_found", "No encontrado");
			team.name = b.name;
			return HttpResponse.json(team);
		}),
		http.delete(`${BASE}/teams/:id`, async ({ request, params }) => {
			await rec("DELETE", request);
			if (!me()) return unauth();
			for (const k of Object.keys(db.teams)) {
				db.teams[k] = (db.teams[k] ?? []).filter((x) => x.id !== params.id);
			}
			return NO_CONTENT();
		}),
		http.put(
			`${BASE}/teams/:id/members/:userId`,
			async ({ request, params }) => {
				await rec("PUT", request);
				await delay(db.latency);
				if (!me()) return unauth();
				const team = Object.values(db.teams)
					.flat()
					.find((x) => x.id === params.id);
				if (!team) return err(404, "not_found", "No encontrado");
				if (!team.memberIds.includes(String(params.userId)))
					team.memberIds.push(String(params.userId));
				return HttpResponse.json(team);
			},
		),
		http.delete(
			`${BASE}/teams/:id/members/:userId`,
			async ({ request, params }) => {
				await rec("DELETE", request);
				await delay(db.latency);
				if (!me()) return unauth();
				const team = Object.values(db.teams)
					.flat()
					.find((x) => x.id === params.id);
				if (!team) return err(404, "not_found", "No encontrado");
				team.memberIds = team.memberIds.filter((x) => x !== params.userId);
				return NO_CONTENT();
			},
		),

		// ---- projects ----
		http.get(`${BASE}/workspaces/:ws/projects`, ({ request, params }) => {
			db.reads.push(`/workspaces/${params.ws}/projects`);
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
			const flag = new URL(request.url).searchParams.get("archived");
			if (flag !== null && !["1", "true", "0", "false"].includes(flag)) {
				return err(422, "validation", "Valor no válido", {
					field: "archived",
					valid: ["1", "true", "0", "false"],
				});
			}
			const archived = flag === "1" || flag === "true";
			return (
				failure(
					"GET",
					`/workspaces/${w.id}/projects${archived ? "?archived=1" : ""}`,
				) ??
				HttpResponse.json(
					visibleProjects(w.id).filter(
						(p) => (p.archivedAt !== null) === archived,
					),
				)
			);
		}),
		http.post(
			`${BASE}/workspaces/:ws/projects`,
			async ({ request, params }) => {
				const b = (await rec("POST", request)) as Partial<ProjectDTO> & {
					key?: string;
					teamIds?: string[];
				};
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
				if (roleIn(w.id) === "guest") return forbidden();
				const bad = failure("POST", `/workspaces/${w.id}/projects`);
				if (bad) return bad;
				const taken = takenKeys(w.id);
				const key = (
					b.key ?? suggestProjectKey(b.name ?? "", taken)
				).toUpperCase();
				if (taken.includes(key)) {
					return err(409, "conflict", "Esa clave ya está en uso", {
						field: "key",
						suggestion: suggestProjectKey(key.replace(/[0-9]+$/, ""), taken),
					});
				}
				const project = makeProject({
					id: id("p"),
					workspaceId: w.id,
					key,
					name: b.name ?? "",
					color: b.color ?? "green",
					icon: b.icon ?? "box",
					description: b.description ?? "",
					visibility: b.visibility ?? "workspace",
				});
				db.projects.push(project);
				// Like the server: a new project starts with the five default statuses.
				db.statuses.push(...makeStatuses(project.id));
				if (b.teamIds?.length) db.projectTeams[project.id] = b.teamIds;
				return HttpResponse.json(
					{
						background: null,
						...project,
						statuses: statusesOf(project.id),
						...cycleSettingsOf(db, project.id),
						following: false,
						...viewerRights(project),
					},
					{ status: 201 },
				);
			},
		),
		http.get(`${BASE}/workspaces/:ws/projects/:ref`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
			const ref = String(params.ref);
			const visible = visibleProjects(w.id);
			const project =
				visible.find((p) => p.id === ref || p.key === ref.toUpperCase()) ??
				visible.find((p) => p.id === db.oldKeys[ref.toUpperCase()]);
			return project
				? HttpResponse.json(projectDetail(project))
				: err(404, "not_found", "No encontramos ese proyecto");
		}),
		http.patch(`${BASE}/projects/:id`, async ({ request, params }) => {
			const { cyclesEnabled, cycleWeeks, background, ...b } = ((await rec(
				"PATCH",
				request,
			)) ?? {}) as Partial<ProjectDTO> & {
				cyclesEnabled?: boolean;
				cycleWeeks?: number;
				background?: { kind?: unknown; color?: unknown } | null;
			};
			if (!me()) return unauth();
			const found = manageable(params.id, { allowArchived: true });
			if ("reply" in found) return found.reply;
			const project = found.project;
			const bad = failure("PATCH", `/projects/${project.id}`);
			if (bad) return bad;
			if (project.archivedAt !== null)
				return err(409, "conflict", "El proyecto está archivado");
			const key = b.key?.toUpperCase();
			if (key && key !== project.key) {
				const taken = takenKeys(project.workspaceId);
				// A retired key stays reserved for the project that had it.
				const ownAlias = db.oldKeys[key] === project.id;
				if (taken.includes(key) && !ownAlias) {
					return err(409, "conflict", "Esa clave ya está en uso", {
						field: "key",
						suggestion: suggestProjectKey(key.replace(/[0-9]+$/, ""), taken),
					});
				}
				db.oldKeys[project.key] = project.id;
			}
			if (
				cycleWeeks !== undefined &&
				(!Number.isInteger(cycleWeeks) || cycleWeeks < 1 || cycleWeeks > 8)
			)
				return err(
					422,
					"validation",
					"Valor no válido en «cycleWeeks»: debe estar entre 1 y 8",
					{ field: "cycleWeeks" },
				);
			// Only a palette color or null comes this way; an image comes by its own upload.
			if (
				background !== undefined &&
				background !== null &&
				(background.kind !== "color" ||
					!(COLOR_NAMES as readonly unknown[]).includes(background.color))
			)
				return err(422, "validation", "Valor no válido en «background»", {
					field: "background",
				});
			if (background !== undefined) {
				if (background === null) delete db.backgrounds[project.id];
				else
					db.backgrounds[project.id] = {
						kind: "color",
						color: background.color as ColorName,
					};
			}
			if (cyclesEnabled !== undefined || cycleWeeks !== undefined)
				db.cycleSettings[project.id] = {
					...cycleSettingsOf(db, project.id),
					...(cyclesEnabled !== undefined ? { cyclesEnabled } : {}),
					...(cycleWeeks !== undefined ? { cycleWeeks } : {}),
				};
			Object.assign(project, b, key ? { key } : {});
			return HttpResponse.json(project);
		}),
		...(["archive", "unarchive"] as const).map((action) =>
			http.post(
				`${BASE}/projects/:id/${action}`,
				async ({ request, params }) => {
					await rec("POST", request);
					if (!me()) return unauth();
					const found = manageable(params.id, { allowArchived: true });
					if ("reply" in found) return found.reply;
					const project = found.project;
					const bad = failure("POST", `/projects/${project.id}/${action}`);
					if (bad) return bad;
					project.archivedAt = action === "archive" ? Date.now() : null;
					return HttpResponse.json(project);
				},
			),
		),
		http.get(`${BASE}/projects/:id/access`, ({ params }) => {
			if (!me()) return unauth();
			const found = manageable(params.id, { allowArchived: true });
			if ("reply" in found) return found.reply;
			const project = found.project;
			const bad = failure("GET", `/projects/${project.id}/access`);
			if (bad) return bad;
			const access: ProjectAccessDTO = {
				visibility: project.visibility,
				teamIds: [...(db.projectTeams[project.id] ?? [])].sort(),
				memberIds: [...(db.projectMembers[project.id] ?? [])].sort(),
			};
			return HttpResponse.json(access);
		}),
		http.put(`${BASE}/projects/:id/access`, async ({ request, params }) => {
			const b = (await rec("PUT", request)) as ProjectAccessDTO;
			if (!me()) return unauth();
			const found = manageable(params.id);
			if ("reply" in found) return found.reply;
			const project = found.project;
			const bad = failure("PUT", `/projects/${project.id}/access`);
			if (bad) return bad;
			const teamIds = [...new Set(b.teamIds)];
			const memberIds = [...new Set(b.memberIds)];
			const teams = db.teams[project.workspaceId] ?? [];
			if (!teamIds.every((tid) => teams.some((team) => team.id === tid))) {
				return err(
					422,
					"validation",
					"Alguno de los equipos no pertenece a este espacio",
					{ field: "teamIds" },
				);
			}
			const before = db.projectMembers[project.id] ?? [];
			const active = (userId: string) =>
				db.members[project.workspaceId]?.some(
					(m) => m.user.id === userId && !m.user.disabled,
				);
			if (!memberIds.every((uid) => before.includes(uid) || active(uid))) {
				return err(
					422,
					"validation",
					"Alguna de las personas no está activa en este espacio",
					{ field: "memberIds" },
				);
			}
			// Nobody locks themselves out: a restricted list that would leave the actor out keeps them in.
			const self = db.session;
			if (
				b.visibility === "restricted" &&
				self &&
				roleIn(project.workspaceId) !== "admin" &&
				!memberIds.includes(self) &&
				!teams.some(
					(team) => teamIds.includes(team.id) && team.memberIds.includes(self),
				)
			) {
				memberIds.push(self);
			}
			project.visibility = b.visibility as ProjectVisibility;
			db.projectTeams[project.id] = teamIds;
			db.projectMembers[project.id] = memberIds;
			const saved: ProjectAccessDTO = {
				visibility: project.visibility,
				teamIds: [...teamIds].sort(),
				memberIds: [...memberIds].sort(),
			};
			return HttpResponse.json(saved);
		}),
		http.get(`${BASE}/projects/:id/people`, ({ params }) => {
			db.reads.push(`/projects/${params.id}/people`);
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (!project || !canRead(project))
				return err(404, "not_found", "No encontramos ese proyecto");
			const broken = failure("GET", `/projects/${project.id}/people`);
			if (broken) return broken;
			// Whoever can read it, plus whoever appears in its tasks without access.
			const inTasks = new Set(
				db.tasks
					.filter((task) => task.projectId === project.id)
					.flatMap((task) => task.assigneeIds),
			);
			const members = db.members[project.workspaceId] ?? [];
			const people: PersonDTO[] = members
				.map((m) => ({
					id: m.user.id,
					name: m.user.name,
					avatarUrl: m.user.avatarUrl,
					kind: m.user.kind,
					disabled: m.user.disabled,
					role: m.role as PersonDTO["role"],
					hasAccess: canReadAs(project, m.user.id),
				}))
				.filter((p) => p.hasAccess || inTasks.has(p.id));
			// Former members still named in its tasks, like the server: no role, no access.
			for (const userId of inTasks) {
				if (members.some((m) => m.user.id === userId)) continue;
				const user = db.users.find((u) => u.id === userId);
				if (user)
					people.push({
						id: user.id,
						name: user.name,
						avatarUrl: user.avatarUrl,
						kind: user.kind,
						disabled: user.disabled,
						role: null,
						hasAccess: false,
					});
			}
			return HttpResponse.json(people);
		}),

		// ---- statuses ----
		http.post(`${BASE}/projects/:id/statuses`, async ({ request, params }) => {
			const b = (await rec("POST", request)) as Pick<
				StatusDTO,
				"name" | "category" | "color"
			> & { afterStatusId?: string | null };
			if (!me()) return unauth();
			const found = manageable(params.id);
			if ("reply" in found) return found.reply;
			const bad = failure("POST", `/projects/${found.project.id}/statuses`);
			if (bad) return bad;
			const existing = statusesOf(found.project.id);
			const name = (b.name ?? "").trim();
			if (name === "" || name.length > 40) {
				return err(422, "validation", "The name is not valid", {
					field: "name",
				});
			}
			if (existing.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
				return err(409, "conflict", "Ya existe un estado con ese nombre", {
					field: "name",
				});
			}
			const sorted = [...existing].sort((x, y) =>
				x.position < y.position ? -1 : 1,
			);
			// Like the server: right after `afterStatusId` (first with null), next to its own category.
			let at = -1;
			if (b.afterStatusId !== undefined) {
				at =
					b.afterStatusId === null
						? -1
						: sorted.findIndex((x) => x.id === b.afterStatusId);
				if (at < 0 && b.afterStatusId !== null)
					return err(
						422,
						"validation",
						"El estado de referencia no pertenece a este proyecto",
						{ field: "afterStatusId" },
					);
				const near = [sorted[at], sorted[at + 1]];
				const fits = sorted.some((x) => x.category === b.category)
					? near.some((x) => x?.category === b.category)
					: near[0]?.category !== near[1]?.category || !near[0];
				if (!fits)
					return err(
						422,
						"validation",
						"Un estado nuevo va junto a los de su categoría: elige un sitio dentro de su grupo",
						{ field: "afterStatusId" },
					);
			} else {
				// Like the server: at the end of its own category, not after Done and Canceled.
				const rank = (c: string) =>
					["unstarted", "started", "done", "canceled"].indexOf(c);
				sorted.forEach((x, i) => {
					if (rank(x.category) <= rank(b.category)) at = i;
				});
			}
			const status: StatusDTO = {
				id: id("s"),
				projectId: found.project.id,
				name,
				category: b.category,
				color: b.color,
				position: generateKeyBetween(
					sorted[at]?.position ?? null,
					sorted[at + 1]?.position ?? null,
				),
				taskCount: 0,
				wipLimit: null,
			};
			db.statuses.push(status);
			return HttpResponse.json(status, { status: 201 });
		}),
		http.patch(`${BASE}/statuses/:id`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as Partial<StatusDTO>;
			if (!me()) return unauth();
			const status = db.statuses.find((x) => x.id === params.id);
			const found = manageable(status?.projectId);
			if (!status || "reply" in found)
				return "reply" in found
					? found.reply
					: err(404, "not_found", "No encontramos ese estado");
			const bad = failure("PATCH", `/statuses/${status.id}`);
			if (bad) return bad;
			const siblings = statusesOf(status.projectId).filter(
				(x) => x.id !== status.id,
			);
			if (
				b.name !== undefined &&
				siblings.some(
					(x) => x.name.toLowerCase() === b.name?.trim().toLowerCase(),
				)
			) {
				return err(409, "conflict", "Ya existe un estado con ese nombre", {
					field: "name",
				});
			}
			if (
				b.category !== undefined &&
				b.category !== status.category &&
				!siblings.some((x) => x.category === status.category)
			) {
				return err(
					409,
					"conflict",
					"Cada categoría necesita al menos un estado",
					{
						category: status.category,
					},
				);
			}
			// The server's `WipLimit`: a whole number from 1 to 999, or null to remove it.
			if (
				b.wipLimit !== undefined &&
				b.wipLimit !== null &&
				(!Number.isInteger(b.wipLimit) ||
					b.wipLimit < 1 ||
					b.wipLimit > WIP_LIMIT_MAX)
			)
				return err(422, "validation", "Valor no válido en «wipLimit»", {
					field: "wipLimit",
				});
			if (b.name !== undefined) status.name = b.name.trim();
			if (b.category !== undefined) status.category = b.category;
			if (b.color !== undefined) status.color = b.color;
			if (b.wipLimit !== undefined) status.wipLimit = b.wipLimit;
			return HttpResponse.json(
				statusesOf(status.projectId).find((x) => x.id === status.id),
			);
		}),
		http.post(`${BASE}/statuses/:id/move`, async ({ request, params }) => {
			const b = (await rec("POST", request)) as {
				afterStatusId: string | null;
			};
			if (!me()) return unauth();
			const status = db.statuses.find((x) => x.id === params.id);
			const found = manageable(status?.projectId);
			if (!status || "reply" in found)
				return "reply" in found
					? found.reply
					: err(404, "not_found", "No encontramos ese estado");
			const bad = failure("POST", `/statuses/${status.id}/move`);
			if (bad) return bad;
			const others = statusesOf(status.projectId).filter(
				(x) => x.id !== status.id,
			);
			let index = -1;
			if (b.afterStatusId !== null) {
				index = others.findIndex((x) => x.id === b.afterStatusId);
				if (index < 0) {
					return err(
						422,
						"validation",
						"El estado de referencia no pertenece a este proyecto",
						{ field: "afterStatusId" },
					);
				}
			}
			status.position = generateKeyBetween(
				index >= 0 ? (others[index]?.position ?? null) : null,
				others[index + 1]?.position ?? null,
			);
			return HttpResponse.json(
				statusesOf(status.projectId).find((x) => x.id === status.id),
			);
		}),
		http.delete(`${BASE}/statuses/:id`, async ({ request, params }) => {
			await rec("DELETE", request);
			if (!me()) return unauth();
			const status = db.statuses.find((x) => x.id === params.id);
			const found = manageable(status?.projectId);
			if (!status || "reply" in found)
				return "reply" in found
					? found.reply
					: err(404, "not_found", "No encontramos ese estado");
			const { search, searchParams } = new URL(request.url);
			// Keep the query with the recorded call: it carries the replacement.
			const recorded = db.calls.at(-1);
			if (recorded) recorded.path += search;
			const replacement = searchParams.get("replacement");
			if (!replacement) {
				return err(
					422,
					"validation",
					"Indica el estado de reemplazo en «replacement»",
					{ field: "replacement" },
				);
			}
			const bad = failure("DELETE", `/statuses/${status.id}`);
			if (bad) return bad;
			const target = db.statuses.find(
				(x) =>
					x.id === replacement &&
					x.id !== status.id &&
					x.projectId === status.projectId,
			);
			if (!target) {
				return err(
					422,
					"validation",
					"Elige otro estado del mismo proyecto para recibir las tareas",
					{ field: "replacementStatusId" },
				);
			}
			const siblings = db.statuses.filter(
				(x) => x.projectId === status.projectId && x.id !== status.id,
			);
			if (!siblings.some((x) => x.category === status.category)) {
				return err(
					409,
					"conflict",
					"Cada categoría necesita al menos un estado",
					{
						category: status.category,
					},
				);
			}
			for (const task of db.tasks) {
				if (task.statusId === status.id) task.statusId = target.id;
			}
			db.statuses = db.statuses.filter((x) => x.id !== status.id);
			return NO_CONTENT();
		}),

		// ---- labels and tasks ----
		http.get(`${BASE}/workspaces/:ws/labels`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
			return HttpResponse.json(
				db.labels
					.filter((l) => l.workspaceId === w.id)
					.sort((a, b) => a.name.localeCompare(b.name)),
			);
		}),
		http.post(`${BASE}/workspaces/:ws/labels`, async ({ request, params }) => {
			const b = (await rec("POST", request)) as Pick<
				LabelDTO,
				"name" | "color"
			>;
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w || !roleIn(w.id)) return err(404, "not_found", "No encontrado");
			if (roleIn(w.id) === "guest") return forbidden();
			const bad = failure("POST", `/workspaces/${w.id}/labels`);
			if (bad) return bad;
			const name = (b.name ?? "").trim();
			if (name === "" || name.length > 40) {
				return err(422, "validation", "The name is not valid", {
					field: "name",
				});
			}
			if (
				db.labels.some(
					(l) =>
						l.workspaceId === w.id &&
						l.name.toLowerCase() === name.toLowerCase(),
				)
			) {
				return err(409, "conflict", "Ya existe una etiqueta con ese nombre", {
					field: "name",
				});
			}
			const label: LabelDTO = {
				id: id("l"),
				workspaceId: w.id,
				name,
				color: b.color,
			};
			db.labels.push(label);
			return HttpResponse.json(label, { status: 201 });
		}),
		http.patch(`${BASE}/labels/:id`, async ({ request, params }) => {
			const b = (await rec("PATCH", request)) as Partial<LabelDTO>;
			if (!me()) return unauth();
			const label = db.labels.find((l) => l.id === params.id);
			if (!label || !roleIn(label.workspaceId))
				return err(404, "not_found", "No encontramos esa etiqueta");
			if (roleIn(label.workspaceId) === "guest") return forbidden();
			const bad = failure("PATCH", `/labels/${label.id}`);
			if (bad) return bad;
			if (
				b.name !== undefined &&
				db.labels.some(
					(l) =>
						l.id !== label.id &&
						l.workspaceId === label.workspaceId &&
						l.name.toLowerCase() === b.name?.trim().toLowerCase(),
				)
			) {
				return err(409, "conflict", "Ya existe una etiqueta con ese nombre", {
					field: "name",
				});
			}
			if (b.name !== undefined) label.name = b.name.trim();
			if (b.color !== undefined) label.color = b.color;
			return HttpResponse.json(label);
		}),
		http.delete(`${BASE}/labels/:id`, async ({ request, params }) => {
			await rec("DELETE", request);
			if (!me()) return unauth();
			const label = db.labels.find((l) => l.id === params.id);
			if (!label || !roleIn(label.workspaceId))
				return err(404, "not_found", "No encontramos esa etiqueta");
			if (roleIn(label.workspaceId) === "guest") return forbidden();
			const bad = failure("DELETE", `/labels/${label.id}`);
			if (bad) return bad;
			db.labels = db.labels.filter((l) => l.id !== label.id);
			for (const task of db.tasks) {
				task.labelIds = task.labelIds.filter((x) => x !== label.id);
			}
			return NO_CONTENT();
		}),
		http.get(`${BASE}/projects/:id/tasks`, ({ request, params }) => {
			const url = new URL(request.url);
			db.reads.push(`/projects/${params.id}/tasks${url.search}`);
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === params.id);
			if (
				!project ||
				!visibleProjects(project.workspaceId).some((p) => p.id === project.id)
			)
				return err(404, "not_found", "No encontramos ese proyecto");
			const bad = failure("GET", `/projects/${project.id}/tasks`);
			if (bad) return bad;
			const limit = Number(url.searchParams.get("limit") ?? 100);
			if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
				return err(422, "validation", "Valor no válido", { field: "limit" });
			}
			const cursor = url.searchParams.get("cursor");
			const offset = cursor === null ? 0 : Number(cursor);
			if (!Number.isInteger(offset) || offset < 0) {
				return err(422, "validation", "Invalid cursor", { field: "cursor" });
			}
			const statusId = url.searchParams.get("statusId");
			const q = url.searchParams.get("q")?.trim().toLowerCase() ?? "";
			const all = db.tasks
				.filter(
					(task) =>
						task.projectId === project.id &&
						(statusId === null || task.statusId === statusId) &&
						(q === "" || task.title.toLowerCase().includes(q)),
				)
				.sort((a, b) => (a.rank < b.rank ? -1 : 1));
			const items = all.slice(offset, offset + limit);
			const next = offset + limit;
			return HttpResponse.json({
				items,
				total: all.length,
				nextCursor: next < all.length ? String(next) : null,
			});
		}),
		http.post(`${BASE}/tasks`, async ({ request }) => {
			const b = (await rec("POST", request)) as {
				projectId: string;
				title?: string;
				description?: string;
				statusId?: string;
				priority?: TaskSummaryDTO["priority"];
				assigneeIds?: string[];
				labelIds?: string[];
				parentId?: string | null;
				type?: string;
				epicId?: string | null;
				cycleId?: string | null;
				milestoneId?: string | null;
				estimate?: number | null;
				startDate?: string | null;
				dueDate?: string | null;
				primaryAssigneeId?: string | null;
				templateId?: string;
			};
			if (!me()) return unauth();
			const project = db.projects.find((p) => p.id === b.projectId);
			if (
				!project ||
				!visibleProjects(project.workspaceId).some((p) => p.id === project.id)
			)
				return err(404, "not_found", "No encontramos ese proyecto");
			if (roleIn(project.workspaceId) === "guest") return forbidden();
			const bad = failure("POST", "/tasks");
			if (bad) return bad;
			if (db.latency > 0) await delay(db.latency);
			if (project.archivedAt !== null)
				return err(409, "conflict", "El proyecto está archivado");
			const title = (b.title ?? "").trim();
			if (title === "" || title.length > 200) {
				return err(422, "validation", "The title is not valid", {
					field: "title",
				});
			}
			const parent = b.parentId
				? db.tasks.find((x) => x.id === b.parentId)
				: undefined;
			if (b.parentId && parent?.projectId !== project.id) {
				return err(
					422,
					"validation",
					"The parent task must be in the same project",
					{ field: "parentId" },
				);
			}
			const type = (b.type ?? "task") as TaskType;
			if (!(TASK_TYPES as readonly string[]).includes(type)) {
				return err(422, "validation", "That type does not exist", {
					field: "type",
					valid: TASK_TYPES,
				});
			}
			const planned =
				(b as { fields?: unknown }).fields === undefined
					? { values: [] as [string, FieldValue][] }
					: planFieldValues(
							db,
							taskHelpers,
							project,
							(b as { fields?: unknown }).fields,
						);
			if ("reply" in planned) return planned.reply;
			const epicId = b.epicId ?? null;
			const epicIssue = epicProblem(
				db,
				{ id: "", projectId: project.id, type },
				epicId,
			);
			if (epicIssue)
				return err(422, "validation", epicIssue, { field: "epicId" });
			const cycleIssue = cycleProblem(db, project.id, b.cycleId ?? null);
			if (cycleIssue)
				return err(422, "validation", cycleIssue.message, {
					field: "cycleId",
					valid: cycleIssue.valid,
				});
			const milestoneIssue = milestoneProblem(
				db,
				project.workspaceId,
				b.milestoneId ?? null,
			);
			if (milestoneIssue)
				return err(422, "validation", milestoneIssue.message, {
					field: "milestoneId",
					valid: milestoneIssue.valid,
				});
			const template =
				b.templateId === undefined
					? undefined
					: db.templates.find(
							(x) => x.id === b.templateId && x.projectId === project.id,
						);
			if (b.templateId !== undefined && !template) {
				return err(
					422,
					"validation",
					"Esa plantilla no existe en este proyecto",
					{ field: "templateId" },
				);
			}
			const projectStatuses = statusesOf(project.id);
			const status = b.statusId
				? projectStatuses.find((x) => x.id === b.statusId)
				: projectStatuses.find((x) => x.category === "unstarted");
			if (!status) {
				return err(
					422,
					"validation",
					"That status does not exist in the project",
					{
						field: "statusId",
					},
				);
			}
			const inProject = db.tasks.filter(
				(task) => task.projectId === project.id,
			);
			const number = Math.max(0, ...inProject.map((task) => task.number)) + 1;
			const task: TaskSummaryDTO = {
				id: id("t"),
				ref: `${project.key}-${number}`,
				number,
				projectId: project.id,
				title,
				statusId: status.id,
				priority: b.priority ?? "none",
				assigneeIds: b.assigneeIds ?? [],
				primaryAssigneeId: b.primaryAssigneeId ?? null,
				labelIds: b.labelIds ?? [],
				estimate: b.estimate ?? null,
				startDate: b.startDate ?? null,
				dueDate: b.dueDate ?? null,
				parentId: parent?.id ?? null,
				type,
				epicId,
				parentEpicId: null,
				cycleId: b.cycleId ?? null,
				milestoneId: b.milestoneId ?? null,
				subtasks: { total: 0, done: 0 },
				// New tasks go to the end of their status.
				rank: `r${String(number).padStart(6, "0")}`,
				createdAt: Date.now(),
				updatedAt: Date.now(),
				completedAt: null,
			};
			db.tasks.push(task);
			// The server's `autoFollow`: the author and the assignees follow it.
			autoFollow(db, [db.session, ...task.assigneeIds], task.id);
			writeFieldValues(db, task.id, planned.values);
			// `templateId` only adds the template's sub-tasks (the other values travel explicitly).
			for (const [i, subtitle] of (template?.body.subtasks ?? []).entries()) {
				const subNumber = number + 1 + i;
				const subId = id("t");
				autoFollow(db, [db.session], subId);
				db.tasks.push({
					...task,
					id: subId,
					ref: `${project.key}-${subNumber}`,
					number: subNumber,
					title: subtitle,
					statusId:
						projectStatuses.find((x) => x.category === "unstarted")?.id ??
						status.id,
					priority: "none",
					assigneeIds: [],
					primaryAssigneeId: null,
					labelIds: [],
					estimate: null,
					startDate: null,
					dueDate: null,
					parentId: task.id,
					type: "task",
					epicId: null,
					parentEpicId: null,
					cycleId: null,
					subtasks: { total: 0, done: 0 },
					rank: `r${String(subNumber).padStart(6, "0")}`,
				});
				task.subtasks = { total: task.subtasks.total + 1, done: 0 };
			}
			if (parent)
				parent.subtasks = {
					...parent.subtasks,
					total: parent.subtasks.total + 1,
				};
			db.descriptions[task.id] = b.description ?? "";
			const detail: TaskDetailDTO = {
				...served(db, task),
				description: b.description ?? "",
				createdBy: db.session,
				project: {
					id: project.id,
					key: project.key,
					name: project.name,
					color: project.color,
					icon: project.icon,
				},
				epic: (() => {
					const epic = liveEpicOf(db, task);
					return epic
						? {
								id: epic.id,
								ref: epic.ref,
								title: epic.title,
								statusCategory:
									db.statuses.find((x) => x.id === epic.statusId)?.category ??
									"unstarted",
								project: {
									id: project.id,
									key: project.key,
									name: project.name,
									color: project.color,
									icon: project.icon,
								},
							}
						: null;
				})(),
				...(type === "epic" ? { epicTaskCount: 0 } : {}),
				parent: parent
					? {
							id: parent.id,
							ref: parent.ref,
							title: parent.title,
							statusCategory:
								db.statuses.find((x) => x.id === parent.statusId)?.category ??
								"unstarted",
							project: {
								id: project.id,
								key: project.key,
								name: project.name,
								color: project.color,
								icon: project.icon,
							},
						}
					: null,
				subtaskRefs: [],
				relations: [],
				hiddenRelationCount: 0,
				attachments: [],
				fields: valuesOfTask(db, task.id),
				following: followsTask(db, task, db.session),
				links: [],
			};
			return HttpResponse.json(withWipWarnings(db, detail, null), {
				status: 201,
			});
		}),

		http.get(`${BASE}/workspaces/:ws/invitations`, ({ params }) => {
			if (!me()) return unauth();
			const w = ws(params.ws);
			if (!w) return err(404, "not_found", "No encontrado");
			if (!isAdmin(w.id)) return forbidden();
			return (
				failure("GET", `/workspaces/${w.id}/invitations`) ??
				HttpResponse.json(db.invitations.filter((i) => i.workspaceId === w.id))
			);
		}),
		http.post(
			`${BASE}/workspaces/:ws/invitations`,
			async ({ request, params }) => {
				const b = (await rec("POST", request)) as {
					email?: string;
					role: Role;
					teamIds?: string[];
				};
				if (!me()) return unauth();
				const w = ws(params.ws);
				if (!w) return err(404, "not_found", "No encontrado");
				if (!isAdmin(w.id)) return forbidden();
				const bad = failure("POST", `/workspaces/${w.id}/invitations`);
				if (bad) return bad;
				// Same rule and answer as the server: guests cannot be in teams.
				if (b.role === "guest" && (b.teamIds?.length ?? 0) > 0) {
					return err(
						422,
						"validation",
						"Las personas invitadas como invitado no pueden estar en equipos",
						{ field: "teamIds" },
					);
				}
				const invitation = makeInvitation({
					id: id("i"),
					workspaceId: w.id,
					email: b.email ?? null,
					role: b.role,
					teamIds: b.teamIds ?? [],
				});
				db.invitations.push(invitation);
				return HttpResponse.json(
					{
						invitation,
						// Like the server: a mailed invitation's link is not handed back.
						url:
							b.email && db.emailed
								? null
								: `http://localhost/invite/tok-${invitation.id}`,
						emailed: Boolean(b.email) && db.emailed,
					},
					{ status: 201 },
				);
			},
		),
		http.delete(`${BASE}/invitations/:id`, async ({ request, params }) => {
			await rec("DELETE", request);
			if (!me()) return unauth();
			db.invitations = db.invitations.filter((i) => i.id !== params.id);
			return NO_CONTENT();
		}),
		http.get(`${BASE}/invitations/by-token/:token`, ({ params }) => {
			const p = db.previews[String(params.token)];
			if (!p || p === "expired")
				return err(410, "expired", "Esta invitación ya no sirve");
			return HttpResponse.json(p);
		}),
		http.post(
			`${BASE}/invitations/by-token/:token/accept`,
			async ({ request, params }) => {
				const b = (await rec("POST", request)) as
					| Record<string, string>
					| undefined;
				const bad = failure(
					"POST",
					`/invitations/by-token/${params.token}/accept`,
				);
				if (bad) return bad;
				const p = db.previews[String(params.token)];
				if (!p || p === "expired")
					return err(410, "expired", "Esta invitación ya no sirve");
				const w = db.workspaces[0];
				if (!w) return err(404, "not_found", "No encontrado");
				let user = me();
				if (!user) {
					user = makeUser({
						id: id("u"),
						name: b?.name ?? "",
						email: p.email ?? b?.email ?? null,
						locale: b?.locale === "en" ? "en" : "es",
					});
					db.users.push(user);
					db.passwords[user.id] = b?.password ?? "";
					db.session = user.id;
				}
				db.members[w.id] = [
					...(db.members[w.id] ?? []),
					makeMember(user, p.role),
				];
				return HttpResponse.json({ user, workspace: w });
			},
		),
	];
}
