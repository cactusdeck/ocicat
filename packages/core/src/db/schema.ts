import {
	type AnySQLiteColumn,
	index,
	integer,
	primaryKey,
	real,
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

export const users = sqliteTable(
	"users",
	{
		id: text("id").primaryKey(),
		kind: text("kind", { enum: ["person", "agent"] }).notNull(),
		email: text("email").unique(),
		name: text("name").notNull(),
		passwordHash: text("password_hash"),
		avatarUrl: text("avatar_url"),
		locale: text("locale").notNull(),
		theme: text("theme").notNull(),
		/** `comfortable` or `compact`: how tight lists and cards are drawn. */
		density: text("density").notNull().default("comfortable"),
		/** `contained` or `full`: whether pages sit in a column or use all the width. */
		contentWidth: text("content_width").notNull().default("contained"),
		/** `drawer` or `modal`: how a task opens from a list or a board. */
		taskView: text("task_view").notNull().default("drawer"),
		isInstanceAdmin: integer("is_instance_admin", {
			mode: "boolean",
		}).notNull(),
		createdAt: integer("created_at").notNull(),
		disabledAt: integer("disabled_at"),
		/** When this email was proven to belong to the person; NULL = never proven. */
		emailVerifiedAt: integer("email_verified_at"),
		/** A `ColorName` for an agent's avatar; NULL = derive one from the id. */
		avatarColor: text("avatar_color"),
		/**
		 * JSON `{ email: { <kind>: boolean } }`: which notices are also mailed.
		 * NULL, or a kind missing, means its default (`DEFAULT_NOTIFY_PREFS`).
		 */
		notifyPrefs: text("notify_prefs"),
		/** The daily digest, in columns so the digest job can filter on them. */
		digestEnabled: integer("digest_enabled", { mode: "boolean" })
			.notNull()
			.default(false),
		/** 0–23, in the installation's time zone. */
		digestHour: integer("digest_hour").notNull().default(8),
		/**
		 * The last day (`YYYY-MM-DD`, installation's zone) the digest was processed
		 * for this person, queued or found empty: one per person and day.
		 */
		digestLastSentOn: text("digest_last_sent_on"),
	},
	(t) => [
		// The digest sweep of every mail pass: who has it on, by hour.
		index("users_digest_enabled_digest_hour_idx").on(
			t.digestEnabled,
			t.digestHour,
		),
	],
);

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
	/** The admin who created a link handed over by hand; null for a mailed link. Checked again when it is used. */
	createdBy: text("created_by").references(() => users.id, {
		onDelete: "cascade",
	}),
});

/**
 * Links that prove a person's email ("Enviar enlace de verificación"): one
 * live link per person (asking again replaces it), 24 h, single use. Only the
 * token's hash is kept, with the address it was sent to: a link proves that
 * address and no other.
 */
export const emailVerifications = sqliteTable("email_verifications", {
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

/**
 * "Dejar de recibir estos correos" links, one per mail sent: single use, 60
 * days, only the token's hash kept. `what` is the JSON list of the notice
 * kinds that mail carried, or `"digest"`.
 */
export const unsubscribeTokens = sqliteTable("unsubscribe_tokens", {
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

export const workspaces = sqliteTable("workspaces", {
	id: text("id").primaryKey(),
	slug: text("slug").notNull().unique(),
	name: text("name").notNull(),
	createdAt: integer("created_at").notNull(),
	/** Whether tokens may delete tasks through MCP/API (default: no). */
	mcpAllowDelete: integer("mcp_allow_delete", { mode: "boolean" })
		.notNull()
		.default(false),
	/** JSON of `WorkspaceAppearance` (accent and logos); null = inherits everything. */
	appearance: text("appearance"),
	/**
	 * The extension that pauses token writes here while it is not the active
	 * one (`services/tokenWriteGuard.ts`); null = no pause.
	 */
	tokenWriteGuard: text("token_write_guard"),
	/** Whose tokens that pause reaches: `agents` (agent members) or `all`; null without one. */
	tokenWriteGuardWho: text("token_write_guard_who", {
		enum: ["agents", "all"],
	}),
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
		/** When the invitation mail went out; NULL = never mailed (the link was handed over). */
		emailedAt: integer("emailed_at"),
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
		/** Free text the MCP `get_context` tool hands to agents. */
		agentInstructions: text("agent_instructions").notNull().default(""),
		/** Cycles (sprints) are off until the project turns them on. */
		cyclesEnabled: integer("cycles_enabled", { mode: "boolean" })
			.notNull()
			.default(false),
		/** Default length of a new cycle, 1 to 8 weeks. */
		cycleWeeks: integer("cycle_weeks").notNull().default(2),
		/** JSON `ProjectBackground` (a palette colour or an image id); NULL = none. */
		background: text("background"),
	},
	(t) => [index("projects_workspace_id_idx").on(t.workspaceId)],
);

/** The image behind a project's board, one per project; served only to people who can read the project. */
export const boardBackgrounds = sqliteTable("board_backgrounds", {
	projectId: text("project_id")
		.primaryKey()
		.references(() => projects.id, cascade),
	storageKey: text("storage_key").notNull().unique(),
	contentType: text("content_type").notNull(),
	size: integer("size").notNull(),
	createdBy: text("created_by").references(() => users.id, setNull),
	createdAt: integer("created_at").notNull(),
});

/**
 * A project's read-only public link ("Compartir"): one live row per project
 * (`revoked_at` null). The token is never stored: `token_hash` (sha256) finds
 * the link and `token_enc` (`ctx.secrets`) shows it again to whoever manages
 * it. The link belongs to the project, not to its creator.
 */
export const publicLinks = sqliteTable(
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
		/** Work-in-progress limit (1..999); null = none. */
		wipLimit: integer("wip_limit"),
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
		/** `task | story | bug | epic` (`TASK_TYPES`). */
		type: text("type").notNull().default("task"),
		/**
		 * The epic (a task of type `epic` in the same project). No foreign key:
		 * services keep it valid and the purge of an epic clears it.
		 */
		epicId: text("epic_id"),
		/**
		 * The cycle (same project, not closed when set). No foreign key, like
		 * `epic_id`: services keep it valid and deleting a cycle clears it.
		 */
		cycleId: text("cycle_id"),
		/**
		 * The milestone (same workspace, not closed when set). No foreign key,
		 * like `cycle_id`: services keep it valid and deleting a milestone clears it.
		 */
		milestoneId: text("milestone_id"),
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
		index("tasks_epic_id_idx").on(t.epicId),
		index("tasks_cycle_id_idx").on(t.cycleId),
		index("tasks_milestone_id_idx").on(t.milestoneId),
	],
);

/**
 * A milestone of a workspace: a target that tasks of any project can work
 * towards. Only `closed_at` is stored of its state. Names are unique per
 * workspace without caring for case or accents (`name_key`).
 */
export const milestones = sqliteTable(
	"milestones",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		name: text("name").notNull(),
		/** `normalizeSearch(name)`: what uniqueness compares. */
		nameKey: text("name_key").notNull(),
		description: text("description").notNull().default(""),
		/** Calendar day `YYYY-MM-DD`. */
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

/**
 * A cycle (sprint) of a project. The state (`upcoming`, `active`, `ended`) is
 * derived from the dates; only `closed_at` is stored.
 */
export const cycles = sqliteTable(
	"cycles",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		/** 1, 2, ... per project. */
		number: integer("number").notNull(),
		name: text("name"),
		/** Calendar days `YYYY-MM-DD`, both included. */
		startDate: text("start_date").notNull(),
		endDate: text("end_date").notNull(),
		closedAt: integer("closed_at"),
		/** JSON `CycleSummary`, written once when the cycle closes. */
		summary: text("summary"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [
		unique("cycles_project_id_number_unique").on(t.projectId, t.number),
		index("cycles_project_id_start_date_idx").on(t.projectId, t.startDate),
	],
);

export const customFields = sqliteTable(
	"custom_fields",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		name: text("name").notNull(),
		/** Normalized name (no diacritics, lowercase): unique per project. */
		searchName: text("search_name").notNull(),
		/** `text | number | date | select | person`; never changes. */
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

export const customFieldOptions = sqliteTable(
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

export const taskFieldValues = sqliteTable(
	"task_field_values",
	{
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		fieldId: text("field_id")
			.notNull()
			.references(() => customFields.id, cascade),
		textValue: text("text_value"),
		numberValue: real("number_value"),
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
		// Set by token-authenticated writes (plan 05); empty for web changes.
		// token_name is kept apart because token_id has no foreign key and the
		// name must outlive the token.
		tokenId: text("token_id"),
		tokenName: text("token_name"),
		clientName: text("client_name"),
		agentSessionId: text("agent_session_id"),
		kind: text("kind").notNull(),
		/** JSON, validated with zod by the services. */
		data: text("data").notNull(),
		createdAt: integer("created_at").notNull(),
		/**
		 * Id of the event that undid this one. No foreign key on purpose:
		 * drizzle-kit emits `ALTER TABLE ADD COLUMN ... REFERENCES` without the
		 * `on delete` action, which would block deleting the undoing event.
		 * Both rows belong to the same task, so they leave together with it.
		 */
		undoneBy: text("undone_by"),
	},
	(t) => [
		index("task_events_task_id_created_at_idx").on(t.taskId, t.createdAt),
		index("task_events_agent_session_id_idx").on(t.agentSessionId),
	],
);

/** Logos and favicons. `workspace_id` null = the installation's own. */
export const brandAssets = sqliteTable(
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

/** Task templates of a project; `body` is the JSON of a TemplateBody (validated on save, sanitised on read). */
export const taskTemplates = sqliteTable(
	"task_templates",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, cascade),
		name: text("name").notNull(),
		/** Normalized name (no diacritics, lowercase): unique per project. */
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
		/** A `NotificationKind` of `@ocicat/shared`. */
		kind: text("kind").notNull(),
		createdAt: integer("created_at").notNull(),
		readAt: integer("read_at"),
	},
	(t) => [
		index("notifications_user_id_read_at_idx").on(t.userId, t.readAt),
		index("notifications_user_id_id_idx").on(t.userId, t.id),
	],
);

/**
 * Who follows (or muted) a task, and who follows a project. One row per person
 * and target. No foreign key on `target_id` (it points to a task or a project):
 * purging a task removes its rows in the same transaction; a task in the trash
 * keeps them, so restoring it brings the following back. A project row is only
 * ever `following` (unfollowing removes it).
 */
export const subscriptions = sqliteTable(
	"subscriptions",
	{
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		targetType: text("target_type", { enum: ["task", "project"] }).notNull(),
		targetId: text("target_id").notNull(),
		state: text("state", { enum: ["following", "muted"] }).notNull(),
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

/**
 * Personal and OAuth tokens. Only `hash` (sha256 of the whole token) and the
 * visible `prefix` are stored. An OAuth authorization is ONE row for its whole
 * refresh family: `hash` and `expires_at` change on each refresh.
 */
export const apiTokens = sqliteTable(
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
		kind: text("kind", { enum: ["pat", "oauth"] }).notNull(),
		prefix: text("prefix").notNull().unique(),
		hash: text("hash").notNull(),
		scope: text("scope", { enum: ["read", "write"] }).notNull(),
		/** JSON array of project ids, validated with zod; NULL = every project the person can see. */
		projectIds: text("project_ids"),
		clientId: text("client_id").references(() => oauthClients.id, setNull),
		createdAt: integer("created_at").notNull(),
		lastUsedAt: integer("last_used_at"),
		expiresAt: integer("expires_at"),
		revokedAt: integer("revoked_at"),
		/**
		 * The person who created the token and saw its secret: its own person,
		 * or the admin who made an agent's token. Null for tokens created before
		 * it was recorded. Disabling that person revokes it.
		 */
		createdBy: text("created_by").references(() => users.id, cascade),
	},
	(t) => [
		index("api_tokens_user_id_idx").on(t.userId),
		index("api_tokens_workspace_id_idx").on(t.workspaceId),
	],
);

/** Dynamically registered (RFC 7591) public OAuth clients. */
export const oauthClients = sqliteTable(
	"oauth_clients",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		/** JSON array of redirect URIs, validated with zod. */
		redirectUris: text("redirect_uris").notNull(),
		createdAt: integer("created_at").notNull(),
		lastUsedAt: integer("last_used_at"),
	},
	(t) => [index("oauth_clients_last_used_at_idx").on(t.lastUsedAt)],
);

/** Single-use authorization codes, stored as sha256 only. */
export const oauthCodes = sqliteTable(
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
		scope: text("scope", { enum: ["read", "write"] }).notNull(),
		projectIds: text("project_ids"),
		expiresAt: integer("expires_at").notNull(),
		usedAt: integer("used_at"),
	},
	(t) => [index("oauth_codes_expires_at_idx").on(t.expiresAt)],
);

/**
 * Refresh tokens (sha256 only) of an authorization family; reuse of a used one
 * kills the family, except a retry of the immediately previous one within the
 * grace window (a lost answer): `replaced_by` is the hash of its successor.
 */
export const oauthRefresh = sqliteTable(
	"oauth_refresh",
	{
		hash: text("hash").primaryKey(),
		tokenId: text("token_id")
			.notNull()
			.references(() => apiTokens.id, cascade),
		familyId: text("family_id").notNull(),
		expiresAt: integer("expires_at").notNull(),
		usedAt: integer("used_at"),
		/** sha256 of the refresh token this one was rotated into; null if never rotated. */
		replacedBy: text("replaced_by"),
	},
	(t) => [
		index("oauth_refresh_family_id_idx").on(t.familyId),
		index("oauth_refresh_token_id_idx").on(t.tokenId),
	],
);

/** "Taken by X until ...": a notice between agents, not a lock. One per task. */
export const taskClaims = sqliteTable(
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

/** One webhook per agent. `secret_enc` is encrypted with the installation key (Ctx.secrets). */
export const agentWebhooks = sqliteTable("agent_webhooks", {
	userId: text("user_id")
		.primaryKey()
		.references(() => users.id, cascade),
	url: text("url").notNull(),
	allowPrivate: integer("allow_private", { mode: "boolean" })
		.notNull()
		.default(false),
	secretEnc: text("secret_enc").notNull(),
	lastStatus: integer("last_status"),
	lastAt: integer("last_at"),
	failures: integer("failures").notNull().default(0),
	/** Why deliveries stopped: 10 failures in a row, or a secret the installation key cannot read. */
	pausedReason: text("paused_reason", { enum: ["failures", "secret"] }),
});

/** Persistent queue of webhook posts, so retries survive a restart. */
export const webhookDeliveries = sqliteTable(
	"webhook_deliveries",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		/** JSON body to post; carries references only, never content. */
		body: text("body").notNull(),
		attempt: integer("attempt").notNull().default(0),
		nextAt: integer("next_at").notNull(),
		state: text("state", { enum: ["pending", "done", "failed"] })
			.notNull()
			.default("pending"),
	},
	(t) => [
		index("webhook_deliveries_state_next_at_idx").on(t.state, t.nextAt),
		index("webhook_deliveries_user_id_idx").on(t.userId),
		index("webhook_deliveries_task_id_idx").on(t.taskId),
		index("webhook_deliveries_user_id_task_id_idx").on(t.userId, t.taskId),
	],
);

/**
 * Workspace webhooks (Integraciones → Webhooks). `events` is a JSON list of
 * `WebhookEvent`, `project_ids` a JSON list of project ids or null (every
 * project). `secret_enc` is encrypted with the installation key. Each body is
 * built at send time with the permissions of `created_by`.
 */
export const webhooks = sqliteTable(
	"webhooks",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		url: text("url").notNull(),
		events: text("events").notNull(),
		projectIds: text("project_ids"),
		/** Off when an admin paused it. */
		active: integer("active", { mode: "boolean" }).notNull().default(true),
		allowPrivate: integer("allow_private", { mode: "boolean" })
			.notNull()
			.default(false),
		secretEnc: text("secret_enc").notNull(),
		failures: integer("failures").notNull().default(0),
		/** Why Ocicat stopped it: 10 failures in a row, or a secret the installation key cannot read. */
		pausedReason: text("paused_reason", { enum: ["failures", "secret"] }),
		lastStatus: integer("last_status"),
		lastAt: integer("last_at"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("webhooks_workspace_id_idx").on(t.workspaceId)],
);

/**
 * Persistent queue and history of workspace webhook posts. References only:
 * the body is built when it is sent. `event_id` is the body's `id`, the same
 * for a redelivery; `task_id` has no foreign key (the body checks at send
 * time). `changes` is the JSON list of `task.updated` fields.
 */
export const webhookEventDeliveries = sqliteTable(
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
		/** When the event happened. */
		at: integer("at").notNull(),
		/** Attempts made. */
		attempt: integer("attempt").notNull().default(0),
		nextAt: integer("next_at").notNull(),
		state: text("state", { enum: ["pending", "done", "failed", "skipped"] })
			.notNull()
			.default("pending"),
		/** HTTP status of the last attempt; null when nothing answered. */
		status: integer("status"),
		durationMs: integer("duration_ms"),
		createdAt: integer("created_at").notNull(),
		/** When the last attempt ended. */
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

/**
 * Mail waiting to go out (`mailOutbox.ts` decides what is due; the server's
 * mail job renders and sends). One row per mail, not per notice: notices of
 * one person that arrive while a row is pending join it. References only:
 * `refs` is the JSON list of notification ids (`notice`) or the digest's
 * `YYYY-MM-DD` day (`digest`); the text is built when it is sent.
 */
export const mailOutbox = sqliteTable(
	"mail_outbox",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, cascade),
		kind: text("kind", { enum: ["notice", "digest"] }).notNull(),
		refs: text("refs").notNull(),
		sendAfter: integer("send_after").notNull(),
		/** Attempts started (counted when a row is claimed). */
		attempts: integer("attempts").notNull().default(0),
		status: text("status", {
			enum: ["pending", "sending", "sent", "skipped", "failed"],
		})
			.notNull()
			.default("pending"),
		/** When the row went `sending`; a stale claim is given back. */
		claimedAt: integer("claimed_at"),
		/** Short, one line, never with credentials. */
		lastError: text("last_error"),
		createdAt: integer("created_at").notNull(),
		sentAt: integer("sent_at"),
	},
	(t) => [
		index("mail_outbox_status_send_after_idx").on(t.status, t.sendAfter),
		index("mail_outbox_user_id_status_idx").on(t.userId, t.status),
	],
);

/**
 * A repository connected to a workspace (Integraciones → GitHub). `secret_enc`
 * is the webhook secret, encrypted with the installation key; GitHub signs
 * each event with it.
 */
export const integrations = sqliteTable(
	"integrations",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		kind: text("kind", { enum: ["github"] }).notNull(),
		label: text("label").notNull(),
		secretEnc: text("secret_enc").notNull(),
		moveOnOpen: integer("move_on_open", { mode: "boolean" })
			.notNull()
			.default(true),
		moveOnMerge: integer("move_on_merge", { mode: "boolean" })
			.notNull()
			.default(true),
		/** When a signed event last arrived. */
		lastEventAt: integer("last_event_at"),
		createdBy: text("created_by").references(() => users.id, setNull),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [index("integrations_workspace_id_idx").on(t.workspaceId)],
);

/**
 * Delivery ids (`X-GitHub-Delivery`) already handled, kept seven days so a
 * redelivery has no second effect.
 */
export const integrationDeliveries = sqliteTable(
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

/**
 * Pull requests and commits linked to a task. `external_id` is
 * `pr:<owner/repo>#<n>` or `commit:<sha40>`: one row per task and thing
 * linked. A link stays when the reference is later removed from the text.
 */
export const taskLinks = sqliteTable(
	"task_links",
	{
		id: text("id").primaryKey(),
		taskId: text("task_id")
			.notNull()
			.references(() => tasks.id, cascade),
		provider: text("provider", { enum: ["github"] }).notNull(),
		kind: text("kind", { enum: ["pr", "commit"] }).notNull(),
		externalId: text("external_id").notNull(),
		repo: text("repo").notNull(),
		number: integer("number"),
		/** The full sha of a commit. */
		sha: text("sha"),
		title: text("title").notNull(),
		state: text("state", { enum: ["open", "merged", "closed"] }).notNull(),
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

/**
 * An import from another tool (Integraciones → Importar). The uploaded file
 * lives in the file store under `storage_key` until the import ends; the
 * server's import runner reads it (`ready` with `preview`, or `failed`) and,
 * once started, writes it piece by piece. `cursor` is how many pieces are
 * written, moved in the same transaction as each piece, so a restart resumes
 * where it stopped. `mapping` holds the admin's choices; `result` the summary.
 */
export const importJobs = sqliteTable(
	"import_jobs",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, cascade),
		source: text("source", { enum: ["jira", "linear", "trello"] }).notNull(),
		state: text("state", {
			enum: [
				"uploaded",
				"ready",
				"queued",
				"running",
				"done",
				"failed",
				"cancelled",
			],
		}).notNull(),
		fileName: text("file_name").notNull(),
		/** `null` once the file is gone (the import ended or was dropped). */
		storageKey: text("storage_key"),
		total: integer("total").notNull().default(0),
		done: integer("done").notNull().default(0),
		cursor: integer("cursor").notNull().default(0),
		/** JSON `ImportPreview`. */
		preview: text("preview"),
		/** JSON: the admin's choices with the ids of what the start created. */
		mapping: text("mapping"),
		/** JSON `ImportResult`. */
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

/**
 * What an import already wrote, by the source's id (`task:<ext>`,
 * `comments:<ext>:<n>`, `project:<ext>`, `status:<project>:<ext>`): the map
 * from the source's ids to Ocicat's, and the guard that nothing is written twice.
 */
export const importItems = sqliteTable(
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
