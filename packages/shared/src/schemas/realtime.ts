import { z } from "zod";
import { EXTENSION_ID } from "../extensionId";
import { MAX_PRESENCE_SCOPES } from "../realtimeLimits";

// Events never carry content: ids, reference, type, author and instant only.
// Whoever receives one asks the API again, which checks permissions.
// Server -> client schemas are lenient (unknown keys are dropped), so a newer
// server can add fields; client -> server schemas are strict.

const Id = z.string().min(1).max(100);
const At = z.number().int().nonnegative();

export const PresenceScope = z.union([
	z.strictObject({ projectId: Id }),
	z.strictObject({ taskId: Id }),
]);
export type PresenceScope = z.infer<typeof PresenceScope>;

export const TaskLiveOp = z.enum([
	"created",
	"updated",
	"moved",
	"deleted",
	"restored",
]);
export const ProjectLiveOp = z.enum([
	"updated",
	"archived",
	"unarchived",
	"access",
	"statuses",
	"fields",
	"templates",
	"cycles",
	"created",
]);

/**
 * An extension's own live event: `name` says what changed, `ids` which ones (at
 * most 200). With `projectId`, only who reads that project receives it;
 * without, who reads the workspace. Ask the extension's API again.
 */
export const ExtLiveEvent = z.object({
	type: z.literal("ext"),
	ext: z.string().regex(EXTENSION_ID),
	name: z.string().min(1).max(64),
	workspaceId: Id,
	projectId: Id.optional(),
	ids: z.array(Id).max(200),
	at: At,
});
export type ExtLiveEvent = z.infer<typeof ExtLiveEvent>;

export const LiveEvent = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("task"),
		op: TaskLiveOp,
		workspaceId: Id,
		projectId: Id,
		taskId: Id,
		ref: Id,
		actorId: Id.nullable(),
		at: At,
	}),
	// A comment created, edited, deleted or reacted to.
	z.object({
		type: z.literal("comments"),
		workspaceId: Id,
		projectId: Id,
		taskId: Id,
		ref: Id,
		actorId: Id.nullable(),
		at: At,
	}),
	z.object({
		type: z.literal("project"),
		op: ProjectLiveOp,
		workspaceId: Id,
		projectId: Id,
		actorId: Id.nullable(),
		at: At,
	}),
	z.object({
		type: z.enum(["labels", "views", "members", "milestones"]),
		workspaceId: Id,
		projectId: Id.nullable().optional(),
		actorId: Id.nullable(),
		at: At,
	}),
	// Delivered only to its recipient (see LiveEventItem.to).
	z.object({
		type: z.literal("notification"),
		workspaceId: Id,
		unread: z.number().int().nonnegative(),
	}),
	// Delivered only to the person whose MCP connections changed ("Probar conexión"): ask the API again.
	z.object({
		type: z.literal("mcp"),
		workspaceId: Id,
		at: At,
	}),
	// Delivered only to that person, once per workspace of theirs: their own account changed
	// (the email was verified). Ask for /auth/me again.
	z.object({
		type: z.literal("me"),
		workspaceId: Id,
		at: At,
	}),
	// Delivered only to that person: they followed or unfollowed a task (`taskId`) or a project
	// (`taskId: null`) in another tab. Ask for that detail again.
	z.object({
		type: z.literal("subscription"),
		workspaceId: Id,
		projectId: Id,
		taskId: Id.nullable(),
		at: At,
	}),
	// The appearance of the installation or a workspace changed: fetch /theme again.
	z.object({
		type: z.literal("theme"),
		workspaceId: Id,
		version: z.number().int().nonnegative(),
		at: At,
	}),
	// Delivered only to the admin who started the import: its state or progress changed. Ask
	// for GET /imports/:id again.
	z.object({
		type: z.literal("import"),
		workspaceId: Id,
		importId: Id,
		at: At,
	}),
	ExtLiveEvent,
	z.object({
		type: z.literal("presence"),
		scope: PresenceScope,
		people: z.array(z.object({ userId: Id, since: At })).max(200),
	}),
]);
export type LiveEvent = z.infer<typeof LiveEvent>;

/** What announce()/EventBus.publish handle: `to` set = only that person's connections. */
export type LiveEventItem = { event: LiveEvent; to?: string };

// `overflow` is part of the vocabulary but the server never says it: a full queue closes with 1013 and no `bye`.
export const ByeReason = z.enum([
	"session",
	"access",
	"limit",
	"overflow",
	"shutdown",
	/** The token of this connection was revoked, expired, or its person lost access. */
	"token",
]);
export type ByeReason = z.infer<typeof ByeReason>;

export const ServerMessage = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("hello"),
		protocol: z.number().int().positive(),
		connId: Id,
		serverTime: At,
	}),
	z.object({ kind: z.literal("event"), event: LiveEvent }),
	// The server has processed `watch` for this workspace: from now on events arrive.
	z.object({ kind: z.literal("watching"), workspaceId: Id }),
	z.object({ kind: z.literal("ping") }),
	z.object({ kind: z.literal("bye"), reason: ByeReason }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

/**
 * Parser for clients. Returns null (ignore the message, keep the socket) for
 * anything it does not understand: bad JSON, an unknown `kind`, an event type
 * a newer server added, or a known one that fails validation. Never throws.
 */
export function parseServerMessage(raw: unknown): ServerMessage | null {
	let value = raw;
	if (typeof raw === "string") {
		try {
			value = JSON.parse(raw);
		} catch {
			return null;
		}
	}
	const parsed = ServerMessage.safeParse(value);
	return parsed.success ? parsed.data : null;
}

export const ClientMessage = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("watch"), workspaceId: Id }),
	z.strictObject({
		kind: z.literal("here"),
		scopes: z.array(PresenceScope).max(MAX_PRESENCE_SCOPES),
	}),
	z.strictObject({ kind: z.literal("pong") }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
