import { PulsoError, unauthenticated } from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import type { Action, Actor, ActorToken, Ctx, Policy, Resource } from "./ctx";
import {
	memberships,
	projectMembers,
	projects,
	projectTeams,
	teamMembers,
	teams,
	users,
	workspaces,
} from "./db/schema";
import type { DbOrTx } from "./db/types";
import {
	pauseReaches,
	readTokenWriteGuard,
	type TokenWriteGuard,
	tokenWritesPausedError,
} from "./services/tokenWriteGuard";

const MEMBER_ACTIONS: readonly Action[] = [
	"workspace.read",
	"member.read",
	"team.read",
];
const INSTANCE_ACTIONS: readonly Action[] = [
	"instance.manage",
	"workspace.create",
];
const GUEST_ACTIONS: readonly Action[] = ["workspace.read"];
/** Members of a workspace may start projects and manage its labels. */
const MEMBER_WORKSPACE_ACTIONS: readonly Action[] = [
	"project.create",
	"label.manage",
	"milestone.read",
	"milestone.manage",
];
const GUEST_PROJECT_ACTIONS: readonly Action[] = [
	"project.read",
	"project.comment",
];
const PROJECT_ACTIONS: readonly Action[] = [
	"project.read",
	"project.comment",
	"project.write",
	"project.manage",
];

/** The only actions a read token may perform. */
const TOKEN_READ_ACTIONS: readonly Action[] = [
	"workspace.read",
	"member.read",
	"team.read",
	"project.read",
	"milestone.read",
];
/** Member-level work a write token may add. Administration is never open to a token. */
const TOKEN_WRITE_ACTIONS: readonly Action[] = [
	"project.comment",
	"project.write",
	"project.create",
	"label.manage",
	"milestone.manage",
];

/** An extension's own action (`ext.<id>.<name>`), never one of Community's. */
const isExtAction = (action: Action): boolean => action.startsWith("ext.");

/**
 * Whether `action` is a write a token may be allowed: Community's member-level
 * work, or an extension's action listed as `write`. What the token write pause
 * stops.
 */
const isTokenWrite = (ctx: Ctx, action: Action): boolean =>
	isExtAction(action)
		? ctx.hooks.tokenActions.write.has(action)
		: TOKEN_WRITE_ACTIONS.includes(action);

const tokenOf = (actor: Actor): ActorToken | undefined =>
	actor.kind === "user" ? actor.token : undefined;

/**
 * What the token itself allows, before any rule about the person. A token can
 * only take rights away: it never makes `can` answer yes where the person
 * could not. Tokens do not administer (project, workspace, members, teams) and
 * never touch the instance. An `ext.*` action is open to a token only when the
 * extension lists it in `ctx.hooks.tokenActions` (`read`: any scope, `write`:
 * scope `write`), with the same workspace and project limits: one listed as
 * `write` reaches, for a token with a project list, only those projects.
 */
function tokenAllows(
	ctx: Ctx,
	token: ActorToken,
	action: Action,
	resource: Resource,
): boolean {
	if (resource.type === "instance") return false;
	if (resource.workspaceId !== token.workspaceId) return false;
	// An extension may open its own actions to tokens, never Community's.
	const ext = isExtAction(action) ? ctx.hooks.tokenActions : null;
	const read = ext ? ext.read.has(action) : TOKEN_READ_ACTIONS.includes(action);
	const write = ext
		? ext.write.has(action)
		: TOKEN_WRITE_ACTIONS.includes(action);
	if (!read && !(token.scope === "write" && write)) return false;
	if (resource.type === "project")
		return (
			token.projectIds === null || token.projectIds.includes(resource.projectId)
		);
	// A token tied to some projects could not see a project it creates, and
	// labels, milestones and an extension's writes on the workspace belong to
	// all of it (they may change tasks of projects outside the list).
	if (
		ext?.write.has(action) ||
		action === "project.create" ||
		action === "label.manage" ||
		action === "milestone.manage"
	)
		return token.projectIds === null;
	return true;
}

export const projectNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese proyecto",
		en: "We could not find that project",
	});

async function loadUser(db: DbOrTx, userId: string) {
	const [user] = await db
		.select({
			isInstanceAdmin: users.isInstanceAdmin,
			disabledAt: users.disabledAt,
			kind: users.kind,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return user ?? null;
}

async function loadRole(db: DbOrTx, workspaceId: string, userId: string) {
	const [row] = await db
		.select({ role: memberships.role })
		.from(memberships)
		.where(
			and(
				eq(memberships.workspaceId, workspaceId),
				eq(memberships.userId, userId),
			),
		)
		.limit(1);
	return row?.role ?? null;
}

async function hasDirectGrant(db: DbOrTx, projectId: string, userId: string) {
	const [row] = await db
		.select({ userId: projectMembers.userId })
		.from(projectMembers)
		.where(
			and(
				eq(projectMembers.projectId, projectId),
				eq(projectMembers.userId, userId),
			),
		)
		.limit(1);
	return row !== undefined;
}

async function hasTeamGrant(db: DbOrTx, projectId: string, userId: string) {
	const [row] = await db
		.select({ teamId: projectTeams.teamId })
		.from(projectTeams)
		.innerJoin(teamMembers, eq(teamMembers.teamId, projectTeams.teamId))
		.where(
			and(
				eq(projectTeams.projectId, projectId),
				eq(teamMembers.userId, userId),
			),
		)
		.limit(1);
	return row !== undefined;
}

/**
 * What the community rules need to know about one actor in one workspace,
 * loaded on first use and kept for the life of ONE service call (one `db`):
 * the user row, the membership, the teams and the direct and team grants by
 * project. Lets a service ask `can` about many projects in a fixed number of
 * queries. Never stored on `ctx`, never shared between calls or transactions.
 */
export interface AccessMemo {
	readonly workspaceId: string;
	readonly db: DbOrTx;
	/** Whose facts these are: a user id, or null for the system actor. */
	readonly userId: string | null;
	/** The token the memo was made for (`null` = a cookie session or the system). */
	readonly tokenId: string | null;
	/** An empty frozen object, this memo's (and so this call's) identity for policies: `q.call`. */
	readonly call: object;
	user(): Promise<{
		isInstanceAdmin: boolean;
		disabledAt: number | null;
		kind: "person" | "agent";
	} | null>;
	role(): Promise<string | null>;
	/** The workspace's token write pause; read only for a token's write actions. */
	writePause(): Promise<TokenWriteGuard | null>;
	visibility(): Promise<Map<string, string>>;
	directGrants(): Promise<Set<string>>;
	teamGrants(): Promise<Set<string>>;
}

const once = <T>(load: () => Promise<T>): (() => Promise<T>) => {
	let pending: Promise<T> | undefined;
	return () => {
		pending ??= load();
		return pending;
	};
};

export function createAccessMemo(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	db: DbOrTx = ctx.db,
): AccessMemo {
	const userId = actor.kind === "user" ? actor.userId : null;
	return {
		workspaceId,
		db,
		userId,
		tokenId: tokenOf(actor)?.id ?? null,
		call: Object.freeze({}),
		user: once(async () => (userId ? loadUser(db, userId) : null)),
		role: once(async () => (userId ? loadRole(db, workspaceId, userId) : null)),
		writePause: once(() => readTokenWriteGuard(db, workspaceId)),
		visibility: once(async () => {
			const rows = await db
				.select({ id: projects.id, visibility: projects.visibility })
				.from(projects)
				.where(eq(projects.workspaceId, workspaceId));
			return new Map(rows.map((r) => [r.id, r.visibility]));
		}),
		directGrants: once(async () => {
			if (!userId) return new Set<string>();
			const rows = await db
				.select({ projectId: projectMembers.projectId })
				.from(projectMembers)
				.innerJoin(projects, eq(projects.id, projectMembers.projectId))
				.where(
					and(
						eq(projectMembers.userId, userId),
						eq(projects.workspaceId, workspaceId),
					),
				);
			return new Set(rows.map((r) => r.projectId));
		}),
		teamGrants: once(async () => {
			if (!userId) return new Set<string>();
			const rows = await db
				.select({ projectId: projectTeams.projectId })
				.from(projectTeams)
				.innerJoin(teamMembers, eq(teamMembers.teamId, projectTeams.teamId))
				.innerJoin(teams, eq(teams.id, teamMembers.teamId))
				.where(
					and(
						eq(teamMembers.userId, userId),
						eq(teams.workspaceId, workspaceId),
					),
				);
			return new Set(rows.map((r) => r.projectId));
		}),
	};
}

/** One memo per workspace for one actor on one db: for a call that may touch several workspaces. */
export type AccessMemos = (workspaceId: string) => AccessMemo;

/** `createAccessMemo`, made on first use for each workspace and kept for the life of the call. */
export function accessMemos(
	ctx: Ctx,
	actor: Actor,
	db: DbOrTx = ctx.db,
): AccessMemos {
	const byWorkspace = new Map<string, AccessMemo>();
	return (workspaceId) => {
		let memo = byWorkspace.get(workspaceId);
		if (!memo) {
			memo = createAccessMemo(ctx, actor, workspaceId, db);
			byWorkspace.set(workspaceId, memo);
		}
		return memo;
	};
}

/** The memo only counts for the same actor, transaction/db and workspace it was made for. */
const usableMemo = (
	memo: AccessMemo | undefined,
	actor: Actor,
	db: DbOrTx,
	resource: Resource,
): AccessMemo | undefined =>
	memo &&
	memo.db === db &&
	memo.userId === (actor.kind === "user" ? actor.userId : null) &&
	memo.tokenId === (tokenOf(actor)?.id ?? null) &&
	resource.type !== "instance" &&
	resource.workspaceId === memo.workspaceId
		? memo
		: undefined;

/** Project rules for a non-instance-admin user; the project must live in the resource's workspace. */
async function canOnProject(
	db: DbOrTx,
	action: Action,
	role: string | null,
	userId: string,
	resource: { workspaceId: string; projectId: string },
	memo?: AccessMemo,
): Promise<boolean> {
	// Sharing has its own rule: a workspace admin's, never a member's.
	const share = action === "project.share";
	if ((!share && !PROJECT_ACTIONS.includes(action)) || role === null)
		return false;
	let visibility: string | undefined;
	if (memo) visibility = (await memo.visibility()).get(resource.projectId);
	else {
		const [project] = await db
			.select({ visibility: projects.visibility })
			.from(projects)
			.where(
				and(
					eq(projects.id, resource.projectId),
					eq(projects.workspaceId, resource.workspaceId),
				),
			)
			.limit(1);
		visibility = project?.visibility;
	}
	if (visibility === undefined) return false;
	const direct = async () =>
		memo
			? (await memo.directGrants()).has(resource.projectId)
			: hasDirectGrant(db, resource.projectId, userId);
	const viaTeam = async () =>
		memo
			? (await memo.teamGrants()).has(resource.projectId)
			: hasTeamGrant(db, resource.projectId, userId);
	if (role === "admin") return true;
	if (share) return false;
	if (role === "guest")
		return GUEST_PROJECT_ACTIONS.includes(action) && (await direct());
	if (role !== "member") return false;
	if (visibility === "workspace") return true;
	return (await direct()) || (await viaTeam());
}

/** Built-in rules of the Community edition; terminal, so it ignores `next`. */
const communityWith =
	(memo?: AccessMemo): Policy =>
	async ({ ctx, actor, action, resource }) => {
		// Community grants no extension action to anyone: only a policy can.
		if (isExtAction(action)) return false;
		if (actor.kind === "system") return true;

		const user = memo
			? await memo.user()
			: await loadUser(ctx.db, actor.userId);
		if (!user || user.disabledAt !== null) return false;
		if (user.isInstanceAdmin) return true;
		// Instance-level actions, or any action aimed at the instance itself,
		// belong to instance admins only, whatever the resource says.
		if (resource.type === "instance" || INSTANCE_ACTIONS.includes(action))
			return false;

		const role = memo
			? await memo.role()
			: await loadRole(ctx.db, resource.workspaceId, actor.userId);
		if (resource.type === "project")
			return canOnProject(ctx.db, action, role, actor.userId, resource, memo);
		if (role === "admin") return true;
		if (role === "member")
			return (
				MEMBER_ACTIONS.includes(action) ||
				MEMBER_WORKSPACE_ACTIONS.includes(action)
			);
		if (role === "guest") return GUEST_ACTIONS.includes(action);
		return false;
	};

export const communityPolicy: Policy = communityWith();

/**
 * Whether `actor` may perform `action` on `resource`. Runs `ctx.policies` in
 * order (each may answer or call `next()`), ending in `communityPolicy`.
 * Unknown or disabled users are denied before any extension policy runs, and a
 * token's own limits (scope, project list, workspace) come right after that.
 * A policy's "yes" to a Community action on the instance, or to an instance
 * action (`instance.manage`, `workspace.create`) on any resource, still needs
 * Community's. An extension's own `ext.*` actions are the policy's to decide.
 * `memo` (one service call, same `db`) only saves queries: it changes no answer,
 * and extension policies are still called for every resource. When it is usable,
 * policies receive its `call` as `q.call`, an empty identity they may remember
 * things by for that call only (see `Policy`).
 */
export async function can(
	ctx: Ctx,
	actor: Actor,
	action: Action,
	resource: Resource,
	db: DbOrTx = ctx.db,
	memo?: AccessMemo,
): Promise<boolean> {
	const m = usableMemo(memo, actor, db, resource);
	if (actor.kind === "user") {
		const user = m ? await m.user() : await loadUser(db, actor.userId);
		if (!user || user.disabledAt !== null) return false;
		// The token's own limits come before every rule, extension ones included.
		if (actor.token && !tokenAllows(ctx, actor.token, action, resource))
			return false;
		// Then the workspace's token write pause, for a write only.
		if (
			actor.token &&
			(await writesPaused(ctx, action, resource, db, m, user.kind))
		)
			return false;
	}

	// Policies read through `ctx.db`; point it at `db` so a transaction is honoured.
	const scoped = db === ctx.db ? ctx : ({ ...ctx, db } as Ctx);
	// The memo is made for one call and one db: its own empty identity is that call's (`q.call`).
	const q = m
		? { ctx: scoped, actor, action, resource, call: m.call }
		: { ctx: scoped, actor, action, resource };
	const community = communityWith(m);
	const policies = scoped.policies;
	const run = (i: number): Promise<boolean> => {
		const policy = policies[i];
		return policy
			? policy(q, () => run(i + 1))
			: community(q, async () => false);
	};
	const allowed = await run(0);
	// No policy makes anyone an installation admin or a workspace creator: for
	// Community's actions on the instance and its instance actions, Community's
	// "no" wins. It has no say on ext.* (it would deny every one).
	if (
		allowed &&
		policies.length > 0 &&
		!isExtAction(action) &&
		(resource.type === "instance" || INSTANCE_ACTIONS.includes(action))
	)
		return community(q, async () => false);
	return allowed;
}

/** Throws `PulsoError` unless `actor` may perform `action` on `resource`. */
export async function assertCan(
	ctx: Ctx,
	actor: Actor | null,
	action: Action,
	resource: Resource,
	db: DbOrTx = ctx.db,
	memo?: AccessMemo,
): Promise<void> {
	if (!actor) throw unauthenticated();
	const m = usableMemo(memo, actor, db, resource);
	if (actor.kind === "user") {
		const user = m ? await m.user() : await loadUser(db, actor.userId);
		if (!user || user.disabledAt !== null) throw unauthenticated();
		// Another workspace does not exist for a token, whoever the person is.
		if (
			actor.token &&
			resource.type !== "instance" &&
			resource.workspaceId !== actor.token.workspaceId
		)
			throw resource.type === "project" ? projectNotFound() : notFound();
		if (resource.type !== "instance" && !user.isInstanceAdmin) {
			const role = m
				? await m.role()
				: await loadRole(db, resource.workspaceId, actor.userId);
			if (role === null)
				throw resource.type === "project" ? projectNotFound() : notFound();
		}
	}
	if (resource.type === "workspace") {
		const [ws] = await db
			.select({ id: workspaces.id })
			.from(workspaces)
			.where(eq(workspaces.id, resource.workspaceId))
			.limit(1);
		if (!ws) throw notFound();
	}
	if (resource.type === "project") {
		const exists = m
			? (await m.visibility()).has(resource.projectId)
			: (
					await db
						.select({ id: projects.id })
						.from(projects)
						.where(
							and(
								eq(projects.id, resource.projectId),
								eq(projects.workspaceId, resource.workspaceId),
							),
						)
						.limit(1)
				).length > 0;
		if (!exists) throw projectNotFound();
		// Whoever cannot even read the project must not learn that it exists.
		if (!(await can(ctx, actor, "project.read", resource, db, m)))
			throw projectNotFound();
	}
	if (!(await can(ctx, actor, action, resource, db, m))) {
		// A token write the workspace's pause stopped says so (read through the memo when there is one).
		if (
			actor.kind === "user" &&
			actor.token &&
			tokenAllows(ctx, actor.token, action, resource)
		) {
			const user = m ? await m.user() : await loadUser(db, actor.userId);
			if (user && (await writesPaused(ctx, action, resource, db, m, user.kind)))
				throw tokenWritesPausedError();
		}
		throw new PulsoError("forbidden", {
			es: "No tienes permiso para hacer esto",
			en: "You don't have permission to do this",
		});
	}
}

/**
 * Whether the workspace's token write pause stops `action` for a token of a
 * `userKind` user: only a token write on a workspace or project resource
 * reads it (through `memo` when usable, else one query).
 */
async function writesPaused(
	ctx: Ctx,
	action: Action,
	resource: Resource,
	db: DbOrTx,
	memo: AccessMemo | undefined,
	userKind: "person" | "agent",
): Promise<boolean> {
	if (resource.type === "instance" || !isTokenWrite(ctx, action)) return false;
	const guard = memo
		? await memo.writePause()
		: await readTokenWriteGuard(db, resource.workspaceId);
	return pauseReaches(guard, ctx.hooks, userKind);
}

const notFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese espacio de trabajo",
		en: "We could not find that workspace",
	});

const FORBIDDEN = () =>
	new PulsoError("forbidden", {
		es: "No tienes permiso para hacer esto",
		en: "You don't have permission to do this",
	});

/**
 * For writes made on the person's behalf that are not guarded by a write
 * action in `can` (their own saved views, inbox marks): a token needs scope
 * `write`, and `workspaceWide` things also need a token without project list.
 * A cookie session passes.
 */
export function assertTokenMayWrite(
	actor: Actor,
	opts: { workspaceWide?: boolean } = {},
): void {
	const token = tokenOf(actor);
	if (!token) return;
	if (token.scope !== "write") throw FORBIDDEN();
	if (opts.workspaceWide && token.projectIds !== null) throw FORBIDDEN();
}

/** For account-level services (profile, password, session, joining): never with a token. */
export function assertNoToken(actor: Actor | null): void {
	if (actor && tokenOf(actor)) throw FORBIDDEN();
}
