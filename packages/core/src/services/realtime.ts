import {
	ExtLiveEvent,
	type LiveEvent,
	type PresenceScope,
	REVALIDATE_MS,
} from "@ocicat/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, ActorToken, Ctx } from "../ctx";
import {
	memberships,
	projects,
	projectTeams,
	tasks,
	workspaces,
} from "../db/schema";
import { queueLiveEvent } from "../db/tx";
import type { Tx } from "../db/types";
import { can, createAccessMemo } from "../policy";
import { sessionValid } from "./auth";
import { type ProjectRow, readableProjectIds } from "./projects";
import type { TaskRow } from "./taskReads";
import { tokenStillValid } from "./tokenAccess";

export const actorIdOf = (actor: Actor): string | null =>
	actor.kind === "user" ? actor.userId : null;

/**
 * Notes `event` to go out once `tx` commits (never before, never if it rolls
 * back). With `to`, only that person's connections receive it. Events carry
 * ids, reference, type, author and instant, never content.
 */
export function announce(tx: Tx, event: LiveEvent, to?: string): void {
	queueLiveEvent(tx, to === undefined ? { event } : { event, to });
}

/**
 * Notes an extension's live event (`type: "ext"`) for after the commit of
 * `tx`, like `announce`. Ids only: anything else in `ev` is dropped. Throws
 * (and so rolls the change back) on an event clients would not accept: a bad
 * extension id, no workspace, more than 200 ids.
 */
export function announceExt(
	tx: Tx,
	ev: {
		ext: string;
		name: string;
		workspaceId: string;
		projectId?: string;
		ids: string[];
		at: number;
	},
	to?: string,
): void {
	announce(tx, ExtLiveEvent.parse({ ...ev, type: "ext" }), to);
}

export const taskRef = (
	task: Pick<TaskRow, "number">,
	project: Pick<ProjectRow, "key">,
): string => `${project.key}-${task.number}`;

type TaskOp = Extract<LiveEvent, { type: "task" }>["op"];
type ProjectOp = Extract<LiveEvent, { type: "project" }>["op"];

export function taskEvent(
	op: TaskOp,
	task: Pick<TaskRow, "id" | "number">,
	project: Pick<ProjectRow, "id" | "workspaceId" | "key">,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "task",
		op,
		workspaceId: project.workspaceId,
		projectId: project.id,
		taskId: task.id,
		ref: taskRef(task, project),
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

export function projectEvent(
	op: ProjectOp,
	project: Pick<ProjectRow, "id" | "workspaceId">,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "project",
		op,
		workspaceId: project.workspaceId,
		projectId: project.id,
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

export function commentsEvent(
	task: Pick<TaskRow, "id" | "number">,
	project: Pick<ProjectRow, "id" | "workspaceId" | "key">,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "comments",
		workspaceId: project.workspaceId,
		projectId: project.id,
		taskId: task.id,
		ref: taskRef(task, project),
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

export function groupEvent(
	type: "labels" | "views" | "members" | "milestones",
	workspaceId: string,
	projectId: string | null,
	actor: Actor,
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type,
		workspaceId,
		projectId,
		actorId: actorIdOf(actor),
		at: ctx.now(),
	};
}

/** The progress or state of an import changed; sent only to whoever started it. */
export function importEvent(
	job: { id: string; workspaceId: string },
	ctx: Pick<Ctx, "now">,
): LiveEvent {
	return {
		type: "import",
		workspaceId: job.workspaceId,
		importId: job.id,
		at: ctx.now(),
	};
}

/**
 * Above this many touched tasks an operation announces only its project-level
 * (or workspace-level) event, never one `task` event per task.
 */
export const BULK_TASK_EVENT_LIMIT = 20;

/**
 * Announces `op` for live tasks by id, in the order given, each with its own
 * project (the tasks may belong to different ones). Deleted or unknown ids are skipped.
 */
export async function announceTaskIds(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	taskIds: (string | null | undefined)[],
	op: TaskOp,
): Promise<void> {
	const ids = [
		...new Set(taskIds.filter((id): id is string => typeof id === "string")),
	];
	if (ids.length === 0) return;
	const rows = await tx
		.select({ task: tasks, project: projects })
		.from(tasks)
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.where(inArray(tasks.id, ids));
	const byId = new Map(rows.map((r) => [r.task.id, r]));
	for (const id of ids) {
		const row = byId.get(id);
		if (row && row.task.deletedAt === null)
			announce(tx, taskEvent(op, row.task, row.project, actor, ctx));
	}
}

/**
 * For operations that touch many tasks: one `task` event per task while there
 * are at most `BULK_TASK_EVENT_LIMIT`; past that, none (the caller has already
 * announced the one project- or workspace-level event that covers them).
 */
export async function announceFewTasks(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	taskIds: string[],
	op: TaskOp,
): Promise<void> {
	if (taskIds.length > BULK_TASK_EVENT_LIMIT) return;
	await announceTaskIds(tx, ctx, actor, taskIds, op);
}

/**
 * A change in who is in a workspace or what role they have. Everyone in the
 * workspace gets a `members` event; the affected person also gets a targeted
 * one so the hub revalidates only them (access, role, removal).
 */
export function announceMember(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	workspaceId: string,
	userId: string | null,
): void {
	const event = groupEvent("members", workspaceId, null, actor, ctx);
	announce(tx, event);
	if (userId !== null) announce(tx, event, userId);
}

/**
 * Tells only `userId`, once per workspace in `workspaceIds`, that their access
 * changed (disabled, instance admin): the hub revalidates just that person.
 */
export function announceAccessOf(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	workspaceIds: string[],
	userId: string,
): void {
	for (const workspaceId of workspaceIds)
		announce(tx, groupEvent("members", workspaceId, null, actor, ctx), userId);
}

export async function workspaceIdsOfUser(
	tx: Tx,
	userId: string,
): Promise<string[]> {
	const rows = await tx
		.select({ id: memberships.workspaceId })
		.from(memberships)
		.where(eq(memberships.userId, userId));
	return rows.map((r) => r.id);
}

export async function allWorkspaceIds(tx: Tx): Promise<string[]> {
	const rows = await tx.select({ id: workspaces.id }).from(workspaces);
	return rows.map((r) => r.id);
}

/** `project access` for every project that grants access to one of these teams. */
export async function announceTeamProjects(
	tx: Tx,
	ctx: Pick<Ctx, "now">,
	actor: Actor,
	teamIds: string[],
): Promise<void> {
	if (teamIds.length === 0) return;
	const rows = await tx
		.selectDistinct({ id: projects.id, workspaceId: projects.workspaceId })
		.from(projectTeams)
		.innerJoin(projects, eq(projects.id, projectTeams.projectId))
		.where(inArray(projectTeams.teamId, teamIds))
		.orderBy(projects.id);
	for (const project of rows)
		announce(tx, projectEvent("access", project, actor, ctx));
}

/** A presence scope resolved to where it lives; what the hub keeps per scope. */
export interface ResolvedScope {
	scope: PresenceScope;
	workspaceId: string;
	projectId: string;
}

export interface Audience {
	/**
	 * Whether `userId` may be sent `event`. Targeted events (`to`) and
	 * `notification` never go through here: the hub delivers those only to
	 * their recipient (after `stillAllowed`), so `notification` answers false.
	 * Calls `observe(event)` first.
	 */
	canReceive(
		userId: string,
		event: LiveEvent,
		token?: ActorToken,
	): Promise<boolean>;
	/**
	 * Synchronous. Forgets the cached readable projects of EVERY person of the
	 * workspace when the event can change who reads what (`project`
	 * access/created/archived/unarchived, `members`). Idempotent per event
	 * object. The hub must call it for each event at publish time, before
	 * queueing any delivery, so no later event is judged with the old cache.
	 */
	observe(event: LiveEvent): void;
	/** Synchronous. `forget()` all, `forget(user)` one person, `forget(undefined, ws)` one workspace, `forget(user, ws)` one entry. */
	forget(userId?: string, workspaceId?: string): void;
	/** Drops entries older than the TTL; the hub calls it on its own timer. */
	sweep(): void;
	size(): number;
	/** Whether the person reads that project right now (cached). */
	canSee(
		userId: string,
		workspaceId: string,
		projectId: string,
		token?: ActorToken,
	): Promise<boolean>;
	/**
	 * Resolves a presence scope for this person: null when it does not exist,
	 * is a deleted task, is outside `workspaceId` or the person cannot read its
	 * project. Not cached for tasks (one query).
	 */
	resolveScope(
		userId: string,
		workspaceId: string,
		scope: PresenceScope,
		token?: ActorToken,
	): Promise<ResolvedScope | null>;
	/**
	 * Fresh, uncached: live session (read-only, never extended), person not
	 * disabled, and able to read the workspace (member, guest or instance admin
	 * of an existing workspace). A connection made with a token passes `token`
	 * (and no session): then the token must still be live (not revoked, not
	 * expired, its person enabled and in the workspace) and belong to this
	 * workspace, instead of a session; with `tokenHash` its secret must also
	 * still be the one the connection opened with.
	 */
	stillAllowed(
		userId: string,
		workspaceId: string,
		sessionId: string | null,
		token?: ActorToken,
		tokenHash?: string,
	): Promise<boolean>;
}

interface AudienceEntry {
	userId: string;
	workspaceId: string;
	/** The token the answers were computed for; `null` for a cookie session. */
	tokenId: string | null;
	loadedAt: number;
	workspaceRead: boolean;
	/** Whether the person sees milestones (members and admins; never guests). */
	milestoneRead: boolean;
	readable: Set<string>;
}

const clearsWorkspace = (
	event: Exclude<LiveEvent, { type: "presence" }>,
): boolean =>
	event.type === "members" ||
	(event.type === "project" &&
		(event.op === "access" ||
			event.op === "created" ||
			event.op === "archived" ||
			event.op === "unarchived"));

/**
 * Who receives which live event. Keeps, per person and workspace, whether they
 * read the workspace and the ids of the projects they read (archived ones
 * included), at a fixed number of queries per fill, for `ttlMs` (default
 * REVALIDATE_MS) or until forgotten. Permission rules are `can`, never copied.
 */
export function createAudience(
	ctx: Ctx,
	opts: { ttlMs?: number } = {},
): Audience {
	const ttlMs = opts.ttlMs ?? REVALIDATE_MS;
	const entries = new Map<string, AudienceEntry>();
	const filling = new Map<string, Promise<AudienceEntry>>();
	const seen = new WeakSet<LiveEvent>();
	// A token only narrows what its person reads, so every answer is kept per
	// (workspace, person, token): a cached answer of one token is never given to
	// the person's session or to another token.
	const keyOf = (
		userId: string,
		workspaceId: string,
		token: ActorToken | undefined,
	) => `${workspaceId}\u0000${userId}\u0000${token?.id ?? ""}`;

	/** The fill in progress per key: forgetting a key removes its guard, so that fill is redone. */
	const guards = new Map<string, { userId: string; workspaceId: string }>();

	const load = async (
		userId: string,
		workspaceId: string,
		token: ActorToken | undefined,
	): Promise<AudienceEntry> => {
		const key = keyOf(userId, workspaceId, token);
		for (;;) {
			const guard = { userId, workspaceId };
			guards.set(key, guard);
			const actor: Actor = {
				kind: "user",
				userId,
				via: token ? "api" : "web",
				...(token ? { token } : {}),
			};
			// One memo: both answers share the user and role reads.
			const memo = createAccessMemo(ctx, actor, workspaceId);
			const resource = { type: "workspace" as const, workspaceId };
			const workspaceRead = await can(
				ctx,
				actor,
				"workspace.read",
				resource,
				ctx.db,
				memo,
			);
			const milestoneRead =
				workspaceRead &&
				(await can(ctx, actor, "milestone.read", resource, ctx.db, memo));
			const readable = workspaceRead
				? new Set(await readableProjectIds(ctx, actor, workspaceId))
				: new Set<string>();
			if (guards.get(key) !== guard) continue;
			guards.delete(key);
			const entry = {
				userId,
				workspaceId,
				tokenId: token?.id ?? null,
				loadedAt: ctx.now(),
				workspaceRead,
				milestoneRead,
				readable,
			};
			entries.set(key, entry);
			return entry;
		}
	};

	/** One fill at a time per person, workspace and token; concurrent callers share it. */
	const fill = (
		userId: string,
		workspaceId: string,
		token: ActorToken | undefined,
	): Promise<AudienceEntry> => {
		const key = keyOf(userId, workspaceId, token);
		const running = filling.get(key);
		if (running) return running;
		const run = load(userId, workspaceId, token).finally(() => {
			if (filling.get(key) === run) filling.delete(key);
			guards.delete(key);
		});
		filling.set(key, run);
		return run;
	};

	const get = async (
		userId: string,
		workspaceId: string,
		token?: ActorToken,
	) => {
		const key = keyOf(userId, workspaceId, token);
		const hit = entries.get(key);
		if (hit && ctx.now() - hit.loadedAt < ttlMs) return hit;
		entries.delete(key);
		return fill(userId, workspaceId, token);
	};

	const forget = (userId?: string, workspaceId?: string) => {
		for (const [key, e] of [...entries])
			if (
				(userId === undefined || e.userId === userId) &&
				(workspaceId === undefined || e.workspaceId === workspaceId)
			)
				entries.delete(key);
		// Fills in progress: their answer may predate the change.
		for (const [key, t] of [...guards])
			if (
				(userId === undefined || t.userId === userId) &&
				(workspaceId === undefined || t.workspaceId === workspaceId)
			)
				guards.delete(key);
	};

	const observe = (event: LiveEvent) => {
		if (event.type === "presence" || seen.has(event)) return;
		seen.add(event);
		if (clearsWorkspace(event)) forget(undefined, event.workspaceId);
	};

	return {
		observe,
		forget,
		size: () => entries.size,
		sweep() {
			const t = ctx.now();
			for (const [key, e] of [...entries])
				if (t - e.loadedAt >= ttlMs) entries.delete(key);
		},
		async canReceive(userId, event, token) {
			observe(event);
			// Presence goes through `canSee` on its scope's project, not here.
			if (event.type === "notification" || event.type === "presence")
				return false;
			const entry = await get(userId, event.workspaceId, token);
			switch (event.type) {
				case "task":
				case "comments":
				case "project":
				case "subscription":
					return entry.readable.has(event.projectId);
				case "views":
				case "labels":
				case "members":
					return event.projectId
						? entry.readable.has(event.projectId)
						: entry.workspaceRead;
				case "milestones":
					return entry.milestoneRead;
				case "ext":
					return event.projectId
						? entry.readable.has(event.projectId)
						: entry.workspaceRead;
				default:
					return entry.workspaceRead;
			}
		},
		async canSee(userId, workspaceId, projectId, token) {
			return (await get(userId, workspaceId, token)).readable.has(projectId);
		},
		async resolveScope(userId, workspaceId, scope, token) {
			let projectId: string;
			if ("projectId" in scope) projectId = scope.projectId;
			else {
				const [row] = await ctx.db
					.select({
						projectId: tasks.projectId,
						workspaceId: projects.workspaceId,
					})
					.from(tasks)
					.innerJoin(projects, eq(projects.id, tasks.projectId))
					.where(and(eq(tasks.id, scope.taskId), isNull(tasks.deletedAt)))
					.limit(1);
				if (!row || row.workspaceId !== workspaceId) return null;
				projectId = row.projectId;
			}
			const entry = await get(userId, workspaceId, token);
			return entry.readable.has(projectId)
				? { scope, workspaceId, projectId }
				: null;
		},
		async stillAllowed(userId, workspaceId, sessionId, token, tokenHash) {
			if (token) {
				// A token connection has no session: the token itself must still be live.
				if (token.workspaceId !== workspaceId) return false;
				if (!(await tokenStillValid(ctx, token.id, userId, tokenHash)))
					return false;
			} else if (
				sessionId === null ||
				!(await sessionValid(ctx, sessionId, userId))
			)
				return false;
			const actor: Actor = {
				kind: "user",
				userId,
				via: token ? "api" : "web",
				...(token ? { token } : {}),
			};
			if (
				!(await can(ctx, actor, "workspace.read", {
					type: "workspace",
					workspaceId,
				}))
			)
				return false;
			const [ws] = await ctx.db
				.select({ id: workspaces.id })
				.from(workspaces)
				.where(eq(workspaces.id, workspaceId))
				.limit(1);
			return ws !== undefined;
		},
	};
}
