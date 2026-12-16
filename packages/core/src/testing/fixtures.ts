import {
	DEFAULT_STATUSES,
	generateKeyBetween,
	generateNKeysBetween,
	type NotificationKind,
	normalizeSearch,
	type SetupInput,
} from "@ocicat/shared";
import { desc, eq } from "drizzle-orm";
import type { Ctx } from "../ctx";
import {
	agentWebhooks,
	apiTokens,
	cycles,
	invitations,
	labels,
	memberships,
	milestones,
	notifications,
	oauthClients,
	oauthCodes,
	oauthRefresh,
	projectKeys,
	projects,
	statuses,
	taskClaims,
	tasks,
	teamMembers,
	teams,
	users,
	views,
	webhookDeliveries,
	workspaces,
} from "../db/schema";
import { setup } from "../services/instance";
import { TEST_EPOCH } from "./harness";

type NewUser = typeof users.$inferInsert;
type NewWorkspace = typeof workspaces.$inferInsert;
type NewMembership = typeof memberships.$inferInsert;
type NewTeam = typeof teams.$inferInsert;
type NewCycle = typeof cycles.$inferInsert;
type NewMilestone = Omit<typeof milestones.$inferInsert, "nameKey"> &
	Partial<Pick<typeof milestones.$inferInsert, "nameKey">>;

/** Inserts a user directly (no service); every field can be overridden. */
export async function seedUser(
	ctx: Pick<Ctx, "db">,
	overrides: Partial<NewUser> = {},
) {
	const id = overrides.id ?? crypto.randomUUID();
	const row = {
		id,
		kind: "person",
		email: `${id}@ocicat.test`,
		name: "Test User",
		passwordHash: null,
		avatarUrl: null,
		locale: "en",
		theme: "system",
		isInstanceAdmin: false,
		createdAt: TEST_EPOCH,
		disabledAt: null,
		avatarColor: null,
		...overrides,
	} satisfies NewUser;
	await ctx.db.insert(users).values(row);
	return row;
}

/** Inserts a workspace directly (no service). */
export async function seedWorkspace(
	ctx: Pick<Ctx, "db">,
	overrides: Partial<NewWorkspace> = {},
) {
	const id = overrides.id ?? crypto.randomUUID();
	const row = {
		id,
		slug: `ws-${id}`,
		name: "Test Workspace",
		createdAt: TEST_EPOCH,
		mcpAllowDelete: false,
		...overrides,
	} satisfies NewWorkspace;
	await ctx.db.insert(workspaces).values(row);
	return row;
}

/** Inserts a membership directly; `role` defaults to "member". */
export async function seedMembership(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewMembership, "workspaceId" | "userId"> & Partial<NewMembership>,
) {
	const row = { role: "member", createdAt: TEST_EPOCH, ...input };
	await ctx.db.insert(memberships).values(row);
	return row;
}

/** Inserts a team directly (no service); `memberIds` also inserts team rows. */
export async function seedTeam(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewTeam, "workspaceId"> &
		Partial<NewTeam> & { memberIds?: string[] },
) {
	const { memberIds = [], ...rest } = input;
	const id = rest.id ?? crypto.randomUUID();
	const row = {
		id,
		name: `Team ${id}`,
		createdAt: TEST_EPOCH,
		...rest,
	} satisfies NewTeam;
	await ctx.db.insert(teams).values(row);
	if (memberIds.length > 0)
		await ctx.db
			.insert(teamMembers)
			.values(memberIds.map((userId) => ({ teamId: id, userId })));
	return row;
}

type NewProject = typeof projects.$inferInsert;
type NewTask = typeof tasks.$inferInsert;
type NewLabel = typeof labels.$inferInsert;
type NewView = typeof views.$inferInsert;

/**
 * Inserts a project directly, its row in `project_keys` and the five default
 * Spanish statuses (positions from `generateNKeysBetween`).
 */
export async function seedProject(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewProject, "workspaceId"> & Partial<NewProject>,
) {
	const id = input.id ?? crypto.randomUUID();
	const project = {
		id,
		key: `P${id
			.replace(/[^A-Za-z0-9]/g, "")
			.slice(0, 6)
			.toUpperCase()}`,
		name: "Test Project",
		description: "",
		color: "green",
		icon: "box",
		visibility: "workspace",
		nextNumber: 1,
		createdBy: null,
		createdAt: TEST_EPOCH,
		archivedAt: null,
		agentInstructions: "",
		...input,
	} satisfies NewProject;
	await ctx.db.insert(projects).values(project);
	await ctx.db.insert(projectKeys).values({
		workspaceId: project.workspaceId,
		key: project.key,
		projectId: id,
		createdAt: project.createdAt,
	});
	const defaults = DEFAULT_STATUSES.es;
	const positions = generateNKeysBetween(null, null, defaults.length);
	const rows = defaults.map((d, i) => ({
		id: crypto.randomUUID(),
		projectId: id,
		name: d.name,
		category: d.category,
		color: d.color,
		position: positions[i] ?? "",
		createdAt: project.createdAt,
	}));
	await ctx.db.insert(statuses).values(rows);
	return { project, statuses: rows };
}

/**
 * Inserts a task directly, like the real service will: takes the project's
 * next number (and bumps `next_number`) and a rank after the project's last one.
 */
export async function seedTask(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewTask, "projectId" | "statusId"> & Partial<NewTask>,
) {
	const [project] = await ctx.db
		.select({ nextNumber: projects.nextNumber })
		.from(projects)
		.where(eq(projects.id, input.projectId));
	if (!project) throw new Error(`Project ${input.projectId} does not exist`);
	const [last] = await ctx.db
		.select({ rank: tasks.rank })
		.from(tasks)
		.where(eq(tasks.projectId, input.projectId))
		.orderBy(desc(tasks.rank))
		.limit(1);
	const title = input.title ?? "Test task";
	const row = {
		id: crypto.randomUUID(),
		number: project.nextNumber,
		title,
		searchText: normalizeSearch(title),
		description: "",
		priority: "none",
		estimate: null,
		startDate: null,
		dueDate: null,
		parentId: null,
		primaryAssigneeId: null,
		rank: generateKeyBetween(last?.rank ?? null, null),
		createdBy: null,
		createdAt: TEST_EPOCH,
		updatedAt: TEST_EPOCH,
		completedAt: null,
		deletedAt: null,
		...input,
	} satisfies NewTask;
	await ctx.db.insert(tasks).values(row);
	await ctx.db
		.update(projects)
		.set({ nextNumber: row.number + 1 })
		.where(eq(projects.id, input.projectId));
	return row;
}

/** Inserts a label directly. */
export async function seedLabel(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewLabel, "workspaceId"> & Partial<NewLabel>,
) {
	const id = input.id ?? crypto.randomUUID();
	const row = {
		id,
		name: `Label ${id}`,
		color: "blue",
		createdAt: TEST_EPOCH,
		...input,
	} satisfies NewLabel;
	await ctx.db.insert(labels).values(row);
	return row;
}

/** Inserts a cycle directly (numbered after the project's last one unless `number` is given). */
export async function seedCycle(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewCycle, "projectId" | "startDate" | "endDate"> &
		Partial<NewCycle>,
) {
	const [last] = await ctx.db
		.select({ number: cycles.number })
		.from(cycles)
		.where(eq(cycles.projectId, input.projectId))
		.orderBy(desc(cycles.number))
		.limit(1);
	const row = {
		id: crypto.randomUUID(),
		number: (last?.number ?? 0) + 1,
		name: null,
		closedAt: null,
		summary: null,
		createdBy: null,
		createdAt: TEST_EPOCH,
		...input,
	} satisfies NewCycle;
	await ctx.db.insert(cycles).values(row);
	return row;
}

/** Inserts a milestone directly (`nameKey` is derived from `name` unless given). */
export async function seedMilestone(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewMilestone, "workspaceId" | "name"> & Partial<NewMilestone>,
) {
	const row = {
		id: crypto.randomUUID(),
		nameKey: normalizeSearch(input.name),
		description: "",
		targetDate: null,
		closedAt: null,
		createdBy: null,
		createdAt: TEST_EPOCH,
		...input,
	} satisfies typeof milestones.$inferInsert;
	await ctx.db.insert(milestones).values(row);
	return row;
}

/** Inserts a saved view directly; `config` is the JSON text of a ViewConfig (defaults to a list with no filter). */
export async function makeView(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewView, "workspaceId" | "ownerId"> & Partial<NewView>,
) {
	const id = input.id ?? crypto.randomUUID();
	const row = {
		id,
		projectId: null,
		name: `View ${id}`,
		shared: false,
		config: JSON.stringify({
			layout: "list",
			filter: { conditions: [] },
			sort: { field: "rank", dir: "asc" },
			groupBy: "none",
		}),
		createdAt: TEST_EPOCH,
		updatedAt: TEST_EPOCH,
		...input,
	} satisfies NewView;
	await ctx.db.insert(views).values(row);
	return row;
}

type NewNotification = typeof notifications.$inferInsert;

/**
 * Inserts an inbox entry directly. Defaults: an unread "mention" with no
 * comment or actor; the id is a random UUID (the service uses `newOrderedId`).
 */
export async function makeNotification(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewNotification, "userId" | "workspaceId" | "taskId"> &
		Partial<NewNotification>,
) {
	const row = {
		id: crypto.randomUUID(),
		commentId: null,
		actorId: null,
		kind: "mention" satisfies NotificationKind,
		createdAt: TEST_EPOCH,
		readAt: null,
		...input,
	} satisfies NewNotification;
	await ctx.db.insert(notifications).values(row);
	return row;
}

type NewApiToken = typeof apiTokens.$inferInsert;
type NewOauthClient = typeof oauthClients.$inferInsert;
type NewOauthCode = typeof oauthCodes.$inferInsert;
type NewOauthRefresh = typeof oauthRefresh.$inferInsert;
type NewTaskClaim = typeof taskClaims.$inferInsert;
type NewAgentWebhook = typeof agentWebhooks.$inferInsert;
type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;

/** 64 hex characters derived from an id, like a sha256 digest (the real hashing is the services' job). */
const fakeHash = (id: string) => id.replaceAll("-", "").padEnd(64, "0");

/** Inserts a personal token directly. The prefix is 8 letters/digits taken from the id. */
export async function makeApiToken(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewApiToken, "userId" | "workspaceId"> & Partial<NewApiToken>,
) {
	const id = input.id ?? crypto.randomUUID();
	const row = {
		id,
		name: "Laptop",
		kind: "pat",
		prefix: id.replaceAll("-", "").slice(0, 8),
		hash: fakeHash(id),
		scope: "write",
		projectIds: null,
		clientId: null,
		createdAt: TEST_EPOCH,
		lastUsedAt: null,
		expiresAt: null,
		revokedAt: null,
		createdBy: null,
		...input,
	} satisfies NewApiToken;
	await ctx.db.insert(apiTokens).values(row);
	return row;
}

/** Inserts a registered OAuth client with one loopback redirect URI. */
export async function makeOauthClient(
	ctx: Pick<Ctx, "db">,
	overrides: Partial<NewOauthClient> = {},
) {
	const row = {
		id: crypto.randomUUID(),
		name: "Test client",
		redirectUris: JSON.stringify(["http://127.0.0.1:8123/callback"]),
		createdAt: TEST_EPOCH,
		lastUsedAt: null,
		...overrides,
	} satisfies NewOauthClient;
	await ctx.db.insert(oauthClients).values(row);
	return row;
}

/** Inserts an unused authorization code that expires ten minutes after the test epoch. */
export async function makeOauthCode(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewOauthCode, "clientId" | "userId" | "workspaceId"> &
		Partial<NewOauthCode>,
) {
	const row = {
		hash: fakeHash(crypto.randomUUID()),
		redirectUri: "http://127.0.0.1:8123/callback",
		codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		scope: "write",
		projectIds: null,
		expiresAt: TEST_EPOCH + 10 * 60_000,
		usedAt: null,
		...input,
	} satisfies NewOauthCode;
	await ctx.db.insert(oauthCodes).values(row);
	return row;
}

/** Inserts an unused refresh token; the family id defaults to a fresh one. */
export async function makeOauthRefresh(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewOauthRefresh, "tokenId"> & Partial<NewOauthRefresh>,
) {
	const row = {
		hash: fakeHash(crypto.randomUUID()),
		familyId: crypto.randomUUID(),
		expiresAt: TEST_EPOCH + 30 * 24 * 60 * 60_000,
		usedAt: null,
		...input,
	} satisfies NewOauthRefresh;
	await ctx.db.insert(oauthRefresh).values(row);
	return row;
}

/** Inserts a task claim that lasts 30 minutes from the test epoch. */
export async function makeTaskClaim(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewTaskClaim, "taskId" | "userId"> & Partial<NewTaskClaim>,
) {
	const row = {
		expiresAt: TEST_EPOCH + 30 * 60_000,
		...input,
	} satisfies NewTaskClaim;
	await ctx.db.insert(taskClaims).values(row);
	return row;
}

/** Inserts an agent webhook with a placeholder encrypted secret (never a real one). */
export async function makeAgentWebhook(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewAgentWebhook, "userId"> & Partial<NewAgentWebhook>,
) {
	const row = {
		url: "https://agent.example.com/hook",
		allowPrivate: false,
		secretEnc: "test-encrypted-secret",
		lastStatus: null,
		lastAt: null,
		failures: 0,
		pausedReason: null,
		...input,
	} satisfies NewAgentWebhook;
	await ctx.db.insert(agentWebhooks).values(row);
	return row;
}

/** Inserts a pending webhook delivery due at the test epoch. */
export async function makeWebhookDelivery(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewWebhookDelivery, "userId" | "taskId"> &
		Partial<NewWebhookDelivery>,
) {
	const row = {
		id: crypto.randomUUID(),
		body: "{}",
		attempt: 0,
		nextAt: TEST_EPOCH,
		state: "pending",
		...input,
	} satisfies NewWebhookDelivery;
	await ctx.db.insert(webhookDeliveries).values(row);
	return row;
}

/** Runs `setup` with sensible defaults; returns its result plus the credentials used. */
export async function seedSetup(ctx: Ctx, overrides: Partial<SetupInput> = {}) {
	const input: SetupInput = {
		instanceName: "Acme",
		workspaceName: "Team Acme",
		name: "Ana",
		email: "ana@team.com",
		password: "correct horse battery",
		// The setup screen in Spanish: what these tests were written against
		// (without one, the first admin is English).
		locale: "es",
		...overrides,
	};
	return { ...(await setup(ctx, input)), input };
}

/** Narrows away `null`/`undefined` in tests, failing with a clear message. */
export function expectDefined<T>(
	value: T | null | undefined,
	what = "value",
): T {
	if (value === null || value === undefined) {
		throw new Error(`Expected ${what} to be defined`);
	}
	return value;
}

type NewInvitation = typeof invitations.$inferInsert;

/**
 * Inserts an invitation directly. `token` (default "invite-token") is hashed
 * into `tokenHash`; `teamIds` is stored as the JSON array the service expects.
 */
export async function seedInvitation(
	ctx: Pick<Ctx, "db" | "sha256">,
	input: Pick<NewInvitation, "workspaceId" | "createdBy"> &
		Partial<Omit<NewInvitation, "teamIds">> & {
			token?: string;
			teamIds?: string[];
		},
) {
	const { token = "invite-token", teamIds = [], ...rest } = input;
	const row = {
		id: crypto.randomUUID(),
		email: null,
		role: "member",
		tokenHash: await ctx.sha256(token),
		createdAt: TEST_EPOCH,
		expiresAt: TEST_EPOCH + 7 * 24 * 60 * 60 * 1000,
		revokedAt: null,
		acceptedAt: null,
		acceptedBy: null,
		...rest,
		teamIds: JSON.stringify(teamIds),
	} satisfies NewInvitation;
	await ctx.db.insert(invitations).values(row);
	return { ...row, token };
}

/**
 * The link of a new invitation (`createInvitation`'s answer): the one handed
 * back, or else, since a mailed invitation never hands it back, the one in
 * the newest mail to its address among `sent`.
 */
export function invitationLink(
	ctx: { sent: readonly { to: string; text: string }[] },
	res: { url: string | null; invitation: { email: string | null } },
): string {
	return (
		res.url ??
		expectDefined(
			[...ctx.sent]
				.reverse()
				.find((m) => m.to === res.invitation.email)
				?.text.match(/https:\/\/\S+\/invite\/\S+/)?.[0],
			"mailed invitation link",
		)
	);
}

/** Waits until `count` mails reached the test mailer (password-reset mail is sent in the background). */
export async function waitForMail(
	ctx: { sent: readonly unknown[] },
	count = 1,
): Promise<void> {
	for (let i = 0; i < 400; i++) {
		if (ctx.sent.length >= count) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error(`Expected ${count} mail(s), got ${ctx.sent.length}`);
}
