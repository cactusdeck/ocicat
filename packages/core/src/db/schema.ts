import {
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
