import {
	type AnyPgColumn,
	bigint,
	boolean,
	customType,
	doublePrecision,
	index,
	pgTable,
	primaryKey,
	unique,
} from "drizzle-orm/pg-core";

// The PostgreSQL mirror of schema.ts: same tables, columns, defaults, keys,
// indexes and foreign keys (`schema-sync.test.ts` holds them equal). Services
// build their SQL with the tables of schema.ts in both dialects; this file
// gives PostgreSQL its migrations, its DDL facts and the tables `aliasOf`
// joins. Comments on the columns live in schema.ts.

/**
 * Text compared byte by byte (`COLLATE "C"`), as SQLite compares it, whatever
 * the locale of the database: fractional rank keys mix digits and both cases,
 * and names must list in the same order on both dialects.
 */
const text = customType<{ data: string; driverData: string }>({
	dataType: () => 'text COLLATE "C"',
});

/**
 * Instants (ms since epoch) and every other SQLite integer: SQLite's hold 64
 * bits and PostgreSQL's `integer` only 32, so all of them are `bigint`, read
 * back as a JS number.
 */
const integer = (name: string) => bigint(name, { mode: "number" });

export const instanceSettings = pgTable("instance_settings", {
	key: text("key").primaryKey(),
	value: text("value").notNull(),
});

export const users = pgTable(
	"users",
	{
		id: text("id").primaryKey(),
		kind: text("kind").notNull(),
		email: text("email").unique(),
		name: text("name").notNull(),
		passwordHash: text("password_hash"),
		avatarUrl: text("avatar_url"),
		locale: text("locale").notNull(),
		theme: text("theme").notNull(),
		density: text("density").notNull().default("comfortable"),
		contentWidth: text("content_width").notNull().default("contained"),
		taskView: text("task_view").notNull().default("drawer"),
		isInstanceAdmin: boolean("is_instance_admin").notNull(),
		createdAt: integer("created_at").notNull(),
		disabledAt: integer("disabled_at"),
		emailVerifiedAt: integer("email_verified_at"),
		avatarColor: text("avatar_color"),
		notifyPrefs: text("notify_prefs"),
		digestEnabled: boolean("digest_enabled").notNull().default(false),
		digestHour: integer("digest_hour").notNull().default(8),
		digestLastSentOn: text("digest_last_sent_on"),
	},
	(t) => [
		index("users_digest_enabled_digest_hour_idx").on(
			t.digestEnabled,
			t.digestHour,
		),
	],
);

export const oauthAccounts = pgTable(
	"oauth_accounts",
	{
		provider: text("provider").notNull(),
		providerUserId: text("provider_user_id").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.provider, t.providerUserId] })],
);

export const sessions = pgTable(
	"sessions",
	{
		id: text("id").primaryKey(),
		tokenHash: text("token_hash").notNull().unique(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: integer("created_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
		lastSeenAt: integer("last_seen_at").notNull(),
		userAgent: text("user_agent"),
	},
	(t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const passwordResets = pgTable("password_resets", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	tokenHash: text("token_hash").notNull().unique(),
	createdAt: integer("created_at").notNull(),
	expiresAt: integer("expires_at").notNull(),
	usedAt: integer("used_at"),
	verifiesEmail: boolean("verifies_email").notNull().default(false),
	createdBy: text("created_by").references(() => users.id, {
		onDelete: "cascade",
	}),
});

export const emailVerifications = pgTable("email_verifications", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	email: text("email").notNull(),
	tokenHash: text("token_hash").notNull().unique(),
	createdAt: integer("created_at").notNull(),
	expiresAt: integer("expires_at").notNull(),
	usedAt: integer("used_at"),
});

export const unsubscribeTokens = pgTable("unsubscribe_tokens", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	tokenHash: text("token_hash").notNull().unique(),
	what: text("what").notNull(),
	createdAt: integer("created_at").notNull(),
	expiresAt: integer("expires_at").notNull(),
	usedAt: integer("used_at"),
});

export const workspaces = pgTable("workspaces", {
	id: text("id").primaryKey(),
	slug: text("slug").notNull().unique(),
	name: text("name").notNull(),
	createdAt: integer("created_at").notNull(),
	mcpAllowDelete: boolean("mcp_allow_delete").notNull().default(false),
	appearance: text("appearance"),
	tokenWriteGuard: text("token_write_guard"),
	tokenWriteGuardWho: text("token_write_guard_who"),
});

export const memberships = pgTable(
	"memberships",
	{
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		role: text("role").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.workspaceId, t.userId] }),
		index("memberships_user_id_idx").on(t.userId),
	],
);

export const teams = pgTable(
	"teams",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [unique("teams_workspace_id_name_unique").on(t.workspaceId, t.name)],
);

export const teamMembers = pgTable(
	"team_members",
	{
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
	},
	(t) => [primaryKey({ columns: [t.teamId, t.userId] })],
);

export const invitations = pgTable(
	"invitations",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		email: text("email"),
		role: text("role").notNull(),
		teamIds: text("team_ids").notNull(),
		tokenHash: text("token_hash").notNull().unique(),
		createdBy: text("created_by")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: integer("created_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
		revokedAt: integer("revoked_at"),
		acceptedAt: integer("accepted_at"),
		acceptedBy: text("accepted_by").references(() => users.id, {
			onDelete: "set null",
		}),
		emailedAt: integer("emailed_at"),
	},
	(t) => [index("invitations_workspace_id_idx").on(t.workspaceId)],
);

const cascade = { onDelete: "cascade" } as const;
const setNull = { onDelete: "set null" } as const;

export const projects = pgTable(
	"projects",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		key: text("key").notNull(),
		name: text("name").notNull(),
		description: text("description").notNull().default(""),
		color: text("color").notNull(),
		icon: text("icon").notNull(),
		visibility: text("visibility").notNull(),
		nextNumber: integer("next_number").notNull().default(1),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
		archivedAt: integer("archived_at"),
		agentInstructions: text("agent_instructions").notNull().default(""),
		cyclesEnabled: boolean("cycles_enabled").notNull().default(false),
		cycleWeeks: integer("cycle_weeks").notNull().default(2),
		background: text("background"),
	},
	(t) => [index("projects_workspace_id_idx").on(t.workspaceId)],
);

export const boardBackgrounds = pgTable("board_backgrounds", {
	projectId: text("project_id")
		.primaryKey()
		.references(() => projects.id, cascade),
	storageKey: text("storage_key").notNull().unique(),
	contentType: text("content_type").notNull(),
	size: integer("size").notNull(),
	createdBy: text("created_by").references(() => users.id, setNull),
	createdAt: integer("created_at").notNull(),
});

export const publicLinks = pgTable(
	"public_links",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		tokenHash: text("token_hash").notNull().unique(),
		tokenEnc: text("token_enc").notNull(),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
		revokedAt: integer("revoked_at"),
	},
	(t) => [index("public_links_project_id_idx").on(t.projectId)],
);

export const projectKeys = pgTable(
	"project_keys",
	{
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		key: text("key").notNull(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.workspaceId, t.key] })],
);

export const projectTeams = pgTable(
	"project_teams",
	{
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id, cascade),
	},
	(t) => [primaryKey({ columns: [t.projectId, t.teamId] })],
);

export const projectMembers = pgTable(
	"project_members",
	{
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.projectId, t.userId] }),
		index("project_members_user_id_idx").on(t.userId),
	],
);

export const statuses = pgTable(
	"statuses",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		name: text("name").notNull(),
		category: text("category").notNull(),
		color: text("color").notNull(),
		position: text("position").notNull(),
		wipLimit: integer("wip_limit"),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("statuses_project_id_position_unique").on(t.projectId, t.position),
	],
);

export const labels = pgTable(
	"labels",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		name: text("name").notNull(),
		color: text("color").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("labels_workspace_id_idx").on(t.workspaceId)],
);

export const tasks = pgTable(
	"tasks",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		number: integer("number").notNull(),
		title: text("title").notNull(),
		searchText: text("search_text").notNull(),
		description: text("description").notNull().default(""),
		statusId: text("status_id")
			.notNull()
			.references(() => statuses.id),
		priority: text("priority").notNull(),
		estimate: integer("estimate"),
		startDate: text("start_date"),
		dueDate: text("due_date"),
		parentId: text("parent_id").references(
			(): AnyPgColumn => tasks.id,
			setNull,
		),
		type: text("type").notNull().default("task"),
		epicId: text("epic_id"),
		cycleId: text("cycle_id"),
		milestoneId: text("milestone_id"),
		primaryAssigneeId: text("primary_assignee_id").references(
			() => users.id,
			setNull,
		),
		rank: text("rank").notNull(),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		completedAt: integer("completed_at"),
		deletedAt: integer("deleted_at"),
	},
	(t) => [
		unique("tasks_project_id_number_unique").on(t.projectId, t.number),
		unique("tasks_project_id_rank_unique").on(t.projectId, t.rank),
		index("tasks_project_id_status_id_rank_idx").on(
			t.projectId,
			t.statusId,
			t.rank,
		),
		index("tasks_parent_id_idx").on(t.parentId),
		index("tasks_epic_id_idx").on(t.epicId),
		index("tasks_cycle_id_idx").on(t.cycleId),
		index("tasks_milestone_id_idx").on(t.milestoneId),
	],
);

export const milestones = pgTable(
	"milestones",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		name: text("name").notNull(),
		nameKey: text("name_key").notNull(),
		description: text("description").notNull().default(""),
		targetDate: text("target_date"),
		closedAt: integer("closed_at"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("milestones_workspace_id_name_key_unique").on(
			t.workspaceId,
			t.nameKey,
		),
	],
);

export const cycles = pgTable(
	"cycles",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		number: integer("number").notNull(),
		name: text("name"),
		startDate: text("start_date").notNull(),
		endDate: text("end_date").notNull(),
		closedAt: integer("closed_at"),
		summary: text("summary"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("cycles_project_id_number_unique").on(t.projectId, t.number),
		index("cycles_project_id_start_date_idx").on(t.projectId, t.startDate),
	],
);

export const customFields = pgTable(
	"custom_fields",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		name: text("name").notNull(),
		searchName: text("search_name").notNull(),
		kind: text("kind").notNull(),
		position: text("position").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("custom_fields_project_id_search_name_unique").on(
			t.projectId,
			t.searchName,
		),
	],
);

export const customFieldOptions = pgTable(
	"custom_field_options",
	{
		id: text("id").primaryKey(),
		fieldId: text("field_id")
			.notNull()
			.references(() => customFields.id, cascade),
		name: text("name").notNull(),
		color: text("color").notNull(),
		position: text("position").notNull(),
	},
	(t) => [index("custom_field_options_field_id_idx").on(t.fieldId)],
);

export const taskFieldValues = pgTable(
	"task_field_values",
	{
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		fieldId: text("field_id")
			.notNull()
			.references(() => customFields.id, cascade),
		textValue: text("text_value"),
		numberValue: doublePrecision("number_value"),
		dateValue: text("date_value"),
		optionId: text("option_id").references(
			() => customFieldOptions.id,
			cascade,
		),
		userId: text("user_id").references(() => users.id, setNull),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.taskId, t.fieldId] }),
		index("task_field_values_field_id_option_id_idx").on(t.fieldId, t.optionId),
		index("task_field_values_field_id_user_id_idx").on(t.fieldId, t.userId),
	],
);

export const taskAssignees = pgTable(
	"task_assignees",
	{
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.taskId, t.userId] }),
		index("task_assignees_user_id_idx").on(t.userId),
	],
);

export const taskLabels = pgTable(
	"task_labels",
	{
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		labelId: text("label_id")
			.notNull()
			.references(() => labels.id, cascade),
	},
	(t) => [
		primaryKey({ columns: [t.taskId, t.labelId] }),
		index("task_labels_label_id_idx").on(t.labelId),
	],
);

export const taskRelations = pgTable(
	"task_relations",
	{
		id: text("id").primaryKey(),
		fromTaskId: text("from_task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		toTaskId: text("to_task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		type: text("type").notNull(),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("task_relations_from_to_type_unique").on(
			t.fromTaskId,
			t.toTaskId,
			t.type,
		),
		index("task_relations_to_task_id_idx").on(t.toTaskId),
	],
);

export const comments = pgTable(
	"comments",
	{
		id: text("id").primaryKey(),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		authorId: text("author_id").references(() => users.id, setNull),
		body: text("body").notNull(),
		createdAt: integer("created_at").notNull(),
		editedAt: integer("edited_at"),
	},
	(t) => [index("comments_task_id_created_at_idx").on(t.taskId, t.createdAt)],
);

export const commentMentions = pgTable(
	"comment_mentions",
	{
		commentId: text("comment_id")
			.notNull()
			.references(() => comments.id, cascade),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
	},
	(t) => [primaryKey({ columns: [t.commentId, t.userId] })],
);

export const commentReactions = pgTable(
	"comment_reactions",
	{
		commentId: text("comment_id")
			.notNull()
			.references(() => comments.id, cascade),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		reaction: text("reaction").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.commentId, t.userId, t.reaction] })],
);

export const taskEvents = pgTable(
	"task_events",
	{
		id: text("id").primaryKey(),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		actorId: text("actor_id").references(() => users.id, setNull),
		via: text("via").notNull(),
		tokenId: text("token_id"),
		tokenName: text("token_name"),
		clientName: text("client_name"),
		agentSessionId: text("agent_session_id"),
		kind: text("kind").notNull(),
		data: text("data").notNull(),
		createdAt: integer("created_at").notNull(),
		undoneBy: text("undone_by"),
	},
	(t) => [
		index("task_events_task_id_created_at_idx").on(t.taskId, t.createdAt),
		index("task_events_agent_session_id_idx").on(t.agentSessionId),
	],
);

export const brandAssets = pgTable(
	"brand_assets",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id").references(() => workspaces.id, cascade),
		storageKey: text("storage_key").notNull().unique(),
		contentType: text("content_type").notNull(),
		size: integer("size").notNull(),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("brand_assets_workspace_id_idx").on(t.workspaceId)],
);

export const attachments = pgTable(
	"attachments",
	{
		id: text("id").primaryKey(),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		uploadedBy: text("uploaded_by").references(() => users.id, setNull),
		name: text("name").notNull(),
		contentType: text("content_type").notNull(),
		size: integer("size").notNull(),
		storageKey: text("storage_key").notNull().unique(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("attachments_task_id_idx").on(t.taskId)],
);

export const views = pgTable(
	"views",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		projectId: text("project_id").references(() => projects.id, cascade),
		ownerId: text("owner_id").references(() => users.id, setNull),
		name: text("name").notNull(),
		shared: boolean("shared").notNull(),
		config: text("config").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		index("views_workspace_id_project_id_idx").on(t.workspaceId, t.projectId),
	],
);

export const taskTemplates = pgTable(
	"task_templates",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		name: text("name").notNull(),
		searchName: text("search_name").notNull(),
		body: text("body").notNull(),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		unique("task_templates_project_id_search_name_unique").on(
			t.projectId,
			t.searchName,
		),
	],
);

export const notifications = pgTable(
	"notifications",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		commentId: text("comment_id").references(() => comments.id, setNull),
		actorId: text("actor_id").references(() => users.id, setNull),
		kind: text("kind").notNull(),
		createdAt: integer("created_at").notNull(),
		readAt: integer("read_at"),
	},
	(t) => [
		index("notifications_user_id_read_at_idx").on(t.userId, t.readAt),
		index("notifications_user_id_id_idx").on(t.userId, t.id),
	],
);

export const subscriptions = pgTable(
	"subscriptions",
	{
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		targetType: text("target_type").notNull(),
		targetId: text("target_id").notNull(),
		state: text("state").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.targetType, t.targetId] }),
		index("subscriptions_target_type_target_id_idx").on(
			t.targetType,
			t.targetId,
		),
	],
);

export const apiTokens = pgTable(
	"api_tokens",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		name: text("name").notNull(),
		kind: text("kind").notNull(),
		prefix: text("prefix").notNull().unique(),
		hash: text("hash").notNull(),
		scope: text("scope").notNull(),
		projectIds: text("project_ids"),
		clientId: text("client_id").references(() => oauthClients.id, setNull),
		createdAt: integer("created_at").notNull(),
		lastUsedAt: integer("last_used_at"),
		expiresAt: integer("expires_at"),
		revokedAt: integer("revoked_at"),
		createdBy: text("created_by").references(() => users.id, cascade),
	},
	(t) => [
		index("api_tokens_user_id_idx").on(t.userId),
		index("api_tokens_workspace_id_idx").on(t.workspaceId),
	],
);

export const oauthClients = pgTable(
	"oauth_clients",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		redirectUris: text("redirect_uris").notNull(),
		createdAt: integer("created_at").notNull(),
		lastUsedAt: integer("last_used_at"),
	},
	(t) => [index("oauth_clients_last_used_at_idx").on(t.lastUsedAt)],
);

export const oauthCodes = pgTable(
	"oauth_codes",
	{
		hash: text("hash").primaryKey(),
		clientId: text("client_id")
			.notNull()
			.references(() => oauthClients.id, cascade),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		redirectUri: text("redirect_uri").notNull(),
		codeChallenge: text("code_challenge").notNull(),
		scope: text("scope").notNull(),
		projectIds: text("project_ids"),
		expiresAt: integer("expires_at").notNull(),
		usedAt: integer("used_at"),
	},
	(t) => [index("oauth_codes_expires_at_idx").on(t.expiresAt)],
);

export const oauthRefresh = pgTable(
	"oauth_refresh",
	{
		hash: text("hash").primaryKey(),
		tokenId: text("token_id")
			.notNull()
			.references(() => apiTokens.id, cascade),
		familyId: text("family_id").notNull(),
		expiresAt: integer("expires_at").notNull(),
		usedAt: integer("used_at"),
		replacedBy: text("replaced_by"),
	},
	(t) => [
		index("oauth_refresh_family_id_idx").on(t.familyId),
		index("oauth_refresh_token_id_idx").on(t.tokenId),
	],
);

export const taskClaims = pgTable(
	"task_claims",
	{
		taskId: text("task_id")
			.primaryKey()
			.references(() => tasks.id, cascade),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		expiresAt: integer("expires_at").notNull(),
	},
	(t) => [index("task_claims_user_id_idx").on(t.userId)],
);

export const agentWebhooks = pgTable("agent_webhooks", {
	userId: text("user_id")
		.primaryKey()
		.references(() => users.id, cascade),
	url: text("url").notNull(),
	allowPrivate: boolean("allow_private").notNull().default(false),
	secretEnc: text("secret_enc").notNull(),
	lastStatus: integer("last_status"),
	lastAt: integer("last_at"),
	failures: integer("failures").notNull().default(0),
	pausedReason: text("paused_reason"),
});

export const webhookDeliveries = pgTable(
	"webhook_deliveries",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		body: text("body").notNull(),
		attempt: integer("attempt").notNull().default(0),
		nextAt: integer("next_at").notNull(),
		state: text("state").notNull().default("pending"),
	},
	(t) => [
		index("webhook_deliveries_state_next_at_idx").on(t.state, t.nextAt),
		index("webhook_deliveries_user_id_idx").on(t.userId),
		index("webhook_deliveries_task_id_idx").on(t.taskId),
		index("webhook_deliveries_user_id_task_id_idx").on(t.userId, t.taskId),
	],
);

export const webhooks = pgTable(
	"webhooks",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		url: text("url").notNull(),
		events: text("events").notNull(),
		projectIds: text("project_ids"),
		active: boolean("active").notNull().default(true),
		allowPrivate: boolean("allow_private").notNull().default(false),
		secretEnc: text("secret_enc").notNull(),
		failures: integer("failures").notNull().default(0),
		pausedReason: text("paused_reason"),
		lastStatus: integer("last_status"),
		lastAt: integer("last_at"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("webhooks_workspace_id_idx").on(t.workspaceId)],
);

export const webhookEventDeliveries = pgTable(
	"webhook_event_deliveries",
	{
		id: text("id").primaryKey(),
		webhookId: text("webhook_id")
			.notNull()
			.references(() => webhooks.id, cascade),
		eventId: text("event_id").notNull(),
		event: text("event").notNull(),
		workspaceId: text("workspace_id").notNull(),
		projectId: text("project_id"),
		taskId: text("task_id"),
		commentId: text("comment_id"),
		actorId: text("actor_id"),
		changes: text("changes"),
		at: integer("at").notNull(),
		attempt: integer("attempt").notNull().default(0),
		nextAt: integer("next_at").notNull(),
		state: text("state").notNull().default("pending"),
		status: integer("status"),
		durationMs: integer("duration_ms"),
		createdAt: integer("created_at").notNull(),
		lastAt: integer("last_at"),
	},
	(t) => [
		index("webhook_event_deliveries_state_next_at_idx").on(t.state, t.nextAt),
		index("webhook_event_deliveries_webhook_id_created_at_idx").on(
			t.webhookId,
			t.createdAt,
		),
	],
);

export const mailOutbox = pgTable(
	"mail_outbox",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		kind: text("kind").notNull(),
		refs: text("refs").notNull(),
		sendAfter: integer("send_after").notNull(),
		attempts: integer("attempts").notNull().default(0),
		status: text("status").notNull().default("pending"),
		claimedAt: integer("claimed_at"),
		lastError: text("last_error"),
		createdAt: integer("created_at").notNull(),
		sentAt: integer("sent_at"),
	},
	(t) => [
		index("mail_outbox_status_send_after_idx").on(t.status, t.sendAfter),
		index("mail_outbox_user_id_status_idx").on(t.userId, t.status),
	],
);

export const integrations = pgTable(
	"integrations",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		kind: text("kind").notNull(),
		label: text("label").notNull(),
		secretEnc: text("secret_enc").notNull(),
		moveOnOpen: boolean("move_on_open").notNull().default(true),
		moveOnMerge: boolean("move_on_merge").notNull().default(true),
		lastEventAt: integer("last_event_at"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("integrations_workspace_id_idx").on(t.workspaceId)],
);

export const integrationDeliveries = pgTable(
	"integration_deliveries",
	{
		integrationId: text("integration_id")
			.notNull()
			.references(() => integrations.id, cascade),
		deliveryId: text("delivery_id").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.integrationId, t.deliveryId] }),
		index("integration_deliveries_created_at_idx").on(t.createdAt),
	],
);

export const taskLinks = pgTable(
	"task_links",
	{
		id: text("id").primaryKey(),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		provider: text("provider").notNull(),
		kind: text("kind").notNull(),
		externalId: text("external_id").notNull(),
		repo: text("repo").notNull(),
		number: integer("number"),
		sha: text("sha"),
		title: text("title").notNull(),
		state: text("state").notNull(),
		author: text("author"),
		url: text("url").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		unique("task_links_task_id_external_id_unique").on(t.taskId, t.externalId),
		index("task_links_external_id_idx").on(t.externalId),
	],
);

export const importJobs = pgTable(
	"import_jobs",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		source: text("source").notNull(),
		state: text("state").notNull(),
		fileName: text("file_name").notNull(),
		storageKey: text("storage_key"),
		total: integer("total").notNull().default(0),
		done: integer("done").notNull().default(0),
		cursor: integer("cursor").notNull().default(0),
		preview: text("preview"),
		mapping: text("mapping"),
		result: text("result"),
		error: text("error"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
		finishedAt: integer("finished_at"),
	},
	(t) => [
		index("import_jobs_workspace_id_created_at_idx").on(
			t.workspaceId,
			t.createdAt,
		),
		index("import_jobs_state_idx").on(t.state),
	],
);

export const importItems = pgTable(
	"import_items",
	{
		importId: text("import_id")
			.notNull()
			.references(() => importJobs.id, cascade),
		key: text("key").notNull(),
		internalId: text("internal_id").notNull(),
	},
	(t) => [primaryKey({ columns: [t.importId, t.key] })],
);
