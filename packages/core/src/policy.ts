import { PulsoError, unauthenticated } from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import type { Action, Actor, Ctx, Policy, Resource } from "./ctx";
import {
	memberships,
	projectMembers,
	projects,
	projectTeams,
	teamMembers,
	users,
	workspaces,
} from "./db/schema";
import type { DbOrTx } from "./db/types";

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

export const projectNotFound = () =>
	new PulsoError("not_found", "No encontramos ese proyecto");

async function loadUser(db: DbOrTx, userId: string) {
	const [user] = await db
		.select({
			isInstanceAdmin: users.isInstanceAdmin,
			disabledAt: users.disabledAt,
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

/** Project rules for a non-instance-admin user; the project must live in the resource's workspace. */
async function canOnProject(
	db: DbOrTx,
	action: Action,
	role: string | null,
	userId: string,
	resource: { workspaceId: string; projectId: string },
): Promise<boolean> {
	if (!PROJECT_ACTIONS.includes(action) || role === null) return false;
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
	if (!project) return false;
	if (role === "admin") return true;
	if (role === "guest")
		return (
			GUEST_PROJECT_ACTIONS.includes(action) &&
			(await hasDirectGrant(db, resource.projectId, userId))
		);
	if (role !== "member") return false;
	if (project.visibility === "workspace") return true;
	return (
		(await hasDirectGrant(db, resource.projectId, userId)) ||
		(await hasTeamGrant(db, resource.projectId, userId))
	);
}

/** Built-in rules of the Community edition; terminal, so it ignores `next`. */
export const communityPolicy: Policy = async ({
	ctx,
	actor,
	action,
	resource,
}) => {
	if (actor.kind === "system") return true;

	const user = await loadUser(ctx.db, actor.userId);
	if (!user || user.disabledAt !== null) return false;
	if (user.isInstanceAdmin) return true;
	// Instance-level actions, or any action aimed at the instance itself,
	// belong to instance admins only, whatever the resource says.
	if (resource.type === "instance" || INSTANCE_ACTIONS.includes(action))
		return false;

	const role = await loadRole(ctx.db, resource.workspaceId, actor.userId);
	if (resource.type === "project")
		return canOnProject(ctx.db, action, role, actor.userId, resource);
	if (role === "admin") return true;
	if (role === "member")
		return (
			MEMBER_ACTIONS.includes(action) ||
			MEMBER_WORKSPACE_ACTIONS.includes(action)
		);
	if (role === "guest") return GUEST_ACTIONS.includes(action);
	return false;
};

/**
 * Whether `actor` may perform `action` on `resource`. Runs `ctx.policies` in
 * order (each may answer or call `next()`), ending in `communityPolicy`.
 * Unknown or disabled users are denied before any extension policy runs.
 */
export async function can(
	ctx: Ctx,
	actor: Actor,
	action: Action,
	resource: Resource,
	db: DbOrTx = ctx.db,
): Promise<boolean> {
	if (actor.kind === "user") {
		const user = await loadUser(db, actor.userId);
		if (!user || user.disabledAt !== null) return false;
	}

	// Policies read through `ctx.db`; point it at `db` so a transaction is honoured.
	const scoped = db === ctx.db ? ctx : ({ ...ctx, db } as Ctx);
	const q = { ctx: scoped, actor, action, resource };
	const run = (i: number): Promise<boolean> => {
		const policy = scoped.policies[i];
		return policy
			? policy(q, () => run(i + 1))
			: communityPolicy(q, async () => false);
	};
	return run(0);
}

/** Throws `PulsoError` unless `actor` may perform `action` on `resource`. */
export async function assertCan(
	ctx: Ctx,
	actor: Actor | null,
	action: Action,
	resource: Resource,
	db: DbOrTx = ctx.db,
): Promise<void> {
	if (!actor) throw unauthenticated();
	if (actor.kind === "user") {
		const user = await loadUser(db, actor.userId);
		if (!user || user.disabledAt !== null) throw unauthenticated();
		if (resource.type !== "instance" && !user.isInstanceAdmin) {
			const role = await loadRole(db, resource.workspaceId, actor.userId);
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
		const [project] = await db
			.select({ id: projects.id })
			.from(projects)
			.where(
				and(
					eq(projects.id, resource.projectId),
					eq(projects.workspaceId, resource.workspaceId),
				),
			)
			.limit(1);
		if (!project) throw projectNotFound();
		// Whoever cannot even read the project must not learn that it exists.
		if (!(await can(ctx, actor, "project.read", resource, db)))
			throw projectNotFound();
	}
	if (!(await can(ctx, actor, action, resource, db))) {
		throw new PulsoError("forbidden", "No tienes permiso para hacer esto");
	}
}

const notFound = () =>
	new PulsoError("not_found", "No encontramos ese espacio de trabajo");
