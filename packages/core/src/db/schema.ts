import {
	type AnySQLiteColumn,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	unique,
} from "drizzle-orm/sqlite-core";

// Dates are integer milliseconds since epoch. Booleans are 0/1 integers.
// users.email and invitations.email are stored already normalized.

export const instanceSettings = sqliteTable("instance_settings", {
	key: text("key").primaryKey(),
	value: text("value").notNull(),
});

export const users = sqliteTable("users", {
	id: text("id").primaryKey(),
	kind: text("kind", { enum: ["person", "agent"] }).notNull(),
	email: text("email").unique(),
	name: text("name").notNull(),
	passwordHash: text("password_hash"),
	avatarUrl: text("avatar_url"),
	locale: text("locale").notNull(),
	theme: text("theme").notNull(),
	isInstanceAdmin: integer("is_instance_admin", { mode: "boolean" }).notNull(),
	createdAt: integer("created_at").notNull(),
	disabledAt: integer("disabled_at"),
	/** When this email was proven to belong to the person; NULL = never proven. */
	emailVerifiedAt: integer("email_verified_at"),
});

export const oauthAccounts = sqliteTable(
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

export const sessions = sqliteTable(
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

export const passwordResets = sqliteTable("password_resets", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	tokenHash: text("token_hash").notNull().unique(),
	createdAt: integer("created_at").notNull(),
	expiresAt: integer("expires_at").notNull(),
	usedAt: integer("used_at"),
	/** True when the link was emailed to the account's address (proves it). */
	verifiesEmail: integer("verifies_email", { mode: "boolean" })
		.notNull()
		.default(false),
});

export const workspaces = sqliteTable("workspaces", {
	id: text("id").primaryKey(),
	slug: text("slug").notNull().unique(),
	name: text("name").notNull(),
	createdAt: integer("created_at").notNull(),
});

export const memberships = sqliteTable(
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

export const teams = sqliteTable(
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

export const teamMembers = sqliteTable(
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

export const invitations = sqliteTable(
	"invitations",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		email: text("email"),
		role: text("role").notNull(),
		// JSON array of team ids, stored as text and parsed with zod by services.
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
	},
	(t) => [index("invitations_workspace_id_idx").on(t.workspaceId)],
);

const cascade = { onDelete: "cascade" } as const;
const setNull = { onDelete: "set null" } as const;

export const projects = sqliteTable(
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
	},
	(t) => [index("projects_workspace_id_idx").on(t.workspaceId)],
);

/** The current and every previous key of each project: old references keep resolving and nobody else can reuse the prefix. */
export const projectKeys = sqliteTable(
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

export const projectTeams = sqliteTable(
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

export const projectMembers = sqliteTable(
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

export const statuses = sqliteTable(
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
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("statuses_project_id_position_unique").on(t.projectId, t.position),
	],
);

export const labels = sqliteTable(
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

export const tasks = sqliteTable(
	"tasks",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		number: integer("number").notNull(),
		title: text("title").notNull(),
		/** Normalized title (no diacritics, lowercase) used for search. */
		searchText: text("search_text").notNull(),
		description: text("description").notNull().default(""),
		// No action on delete: a status that still has tasks cannot be removed.
		statusId: text("status_id")
			.notNull()
			.references(() => statuses.id),
		priority: text("priority").notNull(),
		estimate: integer("estimate"),
		/** Calendar days `YYYY-MM-DD`, not instants. */
		startDate: text("start_date"),
		dueDate: text("due_date"),
		parentId: text("parent_id").references(
			(): AnySQLiteColumn => tasks.id,
			setNull,
		),
		primaryAssigneeId: text("primary_assignee_id").references(
			() => users.id,
			setNull,
		),
		/** Fractional key, unique per project (not per column). */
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
	],
);

export const taskAssignees = sqliteTable(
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

export const taskLabels = sqliteTable(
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

export const taskRelations = sqliteTable(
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

export const comments = sqliteTable(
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

export const commentMentions = sqliteTable(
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

export const commentReactions = sqliteTable(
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

export const taskEvents = sqliteTable(
	"task_events",
	{
		id: text("id").primaryKey(),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		actorId: text("actor_id").references(() => users.id, setNull),
		via: text("via").notNull(),
		// token_id, client_name and agent_session_id stay empty until plan 05.
		tokenId: text("token_id"),
		clientName: text("client_name"),
		agentSessionId: text("agent_session_id"),
		kind: text("kind").notNull(),
		/** JSON, validated with zod by the services. */
		data: text("data").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		index("task_events_task_id_created_at_idx").on(t.taskId, t.createdAt),
	],
);

export const attachments = sqliteTable(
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

/**
 * Saved views (filters, sort, grouping and layout). `project_id` null means a
 * workspace view. A personal view (`shared` = 0) belongs to `owner_id`; because
 * `set null` cannot tell personal from shared, the views service must never
 * return a personal view whose owner is null and must delete a person's
 * personal views when it removes them.
 */
export const views = sqliteTable(
	"views",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		projectId: text("project_id").references(() => projects.id, cascade),
		ownerId: text("owner_id").references(() => users.id, setNull),
		name: text("name").notNull(),
		shared: integer("shared", { mode: "boolean" }).notNull(),
		/** JSON of ViewConfig, validated with zod by the services. */
		config: text("config").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		index("views_workspace_id_project_id_idx").on(t.workspaceId, t.projectId),
	],
);

/**
 * One inbox entry per person and event (a mention, an assignment, a comment or
 * a status change on a task they follow). Carries references only, never the
 * content: the reader asks the API again, which checks permissions. The id is
 * ordered (`newOrderedId`) so `(user_id, id)` pages newest-first.
 */
export const notifications = sqliteTable(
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
		/** A `NotificationKind` of `@cactusdeck/pulso-shared`. */
		kind: text("kind").notNull(),
		createdAt: integer("created_at").notNull(),
		readAt: integer("read_at"),
	},
	(t) => [
		index("notifications_user_id_read_at_idx").on(t.userId, t.readAt),
		index("notifications_user_id_id_idx").on(t.userId, t.id),
	],
);
