import {
	type CreateTeamInput,
	CreateTeamInput as CreateTeamInputSchema,
	OcicatError,
	type TeamDTO,
	type UpdateTeamInput,
	UpdateTeamInput as UpdateTeamInputSchema,
} from "@ocicat/shared";
import { and, asc, eq } from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import { memberships, teamMembers, teams, users } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { toTeamDTO } from "./mappers";
import { announceMember, announceTeamProjects } from "./realtime";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const teamNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos ese equipo",
		en: "We could not find that team",
	});

const normalizeName = (name: string) => name.trim().toLowerCase();

async function memberIdsOf(db: DbOrTx, teamId: string): Promise<string[]> {
	const rows = await db
		.select({ userId: teamMembers.userId })
		.from(teamMembers)
		.where(eq(teamMembers.teamId, teamId))
		.orderBy(asc(teamMembers.userId));
	return rows.map((r) => r.userId);
}

/** Throws `conflict` when another team in the workspace has the same name. */
async function assertNameFree(
	db: DbOrTx,
	workspaceId: string,
	name: string,
	exceptTeamId?: string,
) {
	const rows = await db
		.select({ id: teams.id, name: teams.name })
		.from(teams)
		.where(eq(teams.workspaceId, workspaceId));
	const wanted = normalizeName(name);
	if (
		rows.some((r) => r.id !== exceptTeamId && normalizeName(r.name) === wanted)
	)
		throw new OcicatError(
			"conflict",
			{
				es: "Ya existe un equipo con ese nombre",
				en: "A team with that name already exists",
			},
			{
				field: "name",
			},
		);
}

/**
 * Loads a team and checks `action` on its workspace. Unknown teams and teams in
 * workspaces the actor cannot see are the same `not_found`.
 */
async function loadTeam(
	ctx: Ctx,
	actor: Actor,
	teamId: string,
	action: Action,
	db: DbOrTx,
) {
	const [team] = await db
		.select()
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	if (!team) throw teamNotFound();
	try {
		await assertCan(
			ctx,
			actor,
			action,
			{ type: "workspace", workspaceId: team.workspaceId },
			db,
		);
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw teamNotFound();
		throw e;
	}
	return team;
}

export async function createTeam(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	input: CreateTeamInput,
): Promise<TeamDTO> {
	const data = parseInput(CreateTeamInputSchema, input);
	return runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"team.manage",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		await assertNameFree(tx, ws.id, data.name);
		const row = {
			id: ctx.newId(),
			workspaceId: ws.id,
			name: data.name,
			createdAt: ctx.now(),
		};
		await tx.insert(teams).values(row);
		announceMember(tx, ctx, actor, ws.id, null);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "team.changed",
			workspaceId: ws.id,
			projectId: null,
			targetId: row.id,
			data: { change: "created", name: row.name },
		});
		return toTeamDTO(row, []);
	});
}

export async function listTeams(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<TeamDTO[]> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "team.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select()
		.from(teams)
		.where(eq(teams.workspaceId, ws.id))
		.orderBy(asc(teams.name), asc(teams.id));
	const links = await ctx.db
		.select({ teamId: teamMembers.teamId, userId: teamMembers.userId })
		.from(teamMembers)
		.innerJoin(teams, eq(teams.id, teamMembers.teamId))
		.where(eq(teams.workspaceId, ws.id))
		.orderBy(asc(teamMembers.userId));
	return rows.map((t) =>
		toTeamDTO(
			t,
			links.filter((l) => l.teamId === t.id).map((l) => l.userId),
		),
	);
}

export async function updateTeam(
	ctx: Ctx,
	actor: Actor,
	teamId: string,
	input: UpdateTeamInput,
): Promise<TeamDTO> {
	const data = parseInput(UpdateTeamInputSchema, input);
	return runTx(ctx, async (tx) => {
		const team = await loadTeam(ctx, actor, teamId, "team.manage", tx);
		await assertNameFree(tx, team.workspaceId, data.name, team.id);
		await tx
			.update(teams)
			.set({ name: data.name })
			.where(eq(teams.id, team.id));
		announceMember(tx, ctx, actor, team.workspaceId, null);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "team.changed",
			workspaceId: team.workspaceId,
			projectId: null,
			targetId: team.id,
			data: { change: "renamed", name: data.name },
		});
		return toTeamDTO(
			{ ...team, name: data.name },
			await memberIdsOf(tx, team.id),
		);
	});
}

export async function deleteTeam(
	ctx: Ctx,
	actor: Actor,
	teamId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const team = await loadTeam(ctx, actor, teamId, "team.manage", tx);
		announceMember(tx, ctx, actor, team.workspaceId, null);
		// Before the delete, which cascades away the projects' grants to the team.
		await announceTeamProjects(tx, ctx, actor, [team.id]);
		await tx.delete(teamMembers).where(eq(teamMembers.teamId, team.id));
		await tx.delete(teams).where(eq(teams.id, team.id));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "team.changed",
			workspaceId: team.workspaceId,
			projectId: null,
			targetId: team.id,
			data: { change: "deleted", name: team.name },
		});
	});
}

export async function addTeamMember(
	ctx: Ctx,
	actor: Actor,
	teamId: string,
	userId: string,
): Promise<TeamDTO> {
	return runTx(ctx, async (tx) => {
		const team = await loadTeam(ctx, actor, teamId, "team.manage", tx);
		const [membership] = await tx
			.select({ role: memberships.role, disabledAt: users.disabledAt })
			.from(memberships)
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(memberships.workspaceId, team.workspaceId),
					eq(memberships.userId, userId),
				),
			)
			.limit(1);
		if (!membership)
			throw new OcicatError(
				"validation",
				{
					es: "Esa persona no pertenece a este espacio",
					en: "That person does not belong to this workspace",
				},
				{ field: "userId" },
			);
		if (membership.disabledAt !== null)
			throw new OcicatError(
				"validation",
				{ es: "Esa cuenta está desactivada", en: "That account is disabled" },
				{
					field: "userId",
				},
			);
		if (membership.role === "guest")
			throw new OcicatError(
				"validation",
				{
					es: "Las personas invitadas no pueden estar en equipos",
					en: "Guests cannot be in teams",
				},
				{ field: "userId" },
			);
		await tx
			.insert(teamMembers)
			.values({ teamId: team.id, userId })
			.onConflictDoNothing();
		announceMember(tx, ctx, actor, team.workspaceId, userId);
		await announceTeamProjects(tx, ctx, actor, [team.id]);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "team.changed",
			workspaceId: team.workspaceId,
			projectId: null,
			targetId: team.id,
			data: { change: "member_added", userId },
		});
		return toTeamDTO(team, await memberIdsOf(tx, team.id));
	});
}

export async function removeTeamMember(
	ctx: Ctx,
	actor: Actor,
	teamId: string,
	userId: string,
): Promise<TeamDTO> {
	return runTx(ctx, async (tx) => {
		const team = await loadTeam(ctx, actor, teamId, "team.manage", tx);
		await tx
			.delete(teamMembers)
			.where(
				and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)),
			);
		announceMember(tx, ctx, actor, team.workspaceId, userId);
		await announceTeamProjects(tx, ctx, actor, [team.id]);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "team.changed",
			workspaceId: team.workspaceId,
			projectId: null,
			targetId: team.id,
			data: { change: "member_removed", userId },
		});
		return toTeamDTO(team, await memberIdsOf(tx, team.id));
	});
}
