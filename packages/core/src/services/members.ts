import {
	type MemberDTO,
	OcicatError,
	type UpdateMemberInput,
	UpdateMemberInput as UpdateMemberInputSchema,
} from "@ocicat/shared";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	apiTokens,
	memberships,
	oauthRefresh,
	projectMembers,
	projects,
	teamMembers,
	teams,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { assertCan, assertNoToken } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import {
	revokeCredentials,
	revokeInvitationsBy,
	revokeTokensIssuedBy,
} from "./credentials";
import { toMemberDTO } from "./mappers";
import {
	allWorkspaceIds,
	announceAccessOf,
	announceMember,
	workspaceIdsOfUser,
} from "./realtime";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { dropViewsOf } from "./viewCleanup";
import { resolveWorkspace, workspaceNotFound } from "./workspaces";

const lastAdmin = () =>
	new OcicatError("conflict", {
		es: "El espacio necesita al menos un administrador",
		en: "The workspace needs at least one administrator",
	});
const notAMember = () =>
	new OcicatError("not_found", {
		es: "Esa persona no pertenece a este espacio",
		en: "That person does not belong to this workspace",
	});

async function findMembership(db: DbOrTx, workspaceId: string, userId: string) {
	const [row] = await db
		.select({ membership: memberships, user: users })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			and(
				eq(memberships.workspaceId, workspaceId),
				eq(memberships.userId, userId),
			),
		)
		.limit(1);
	return row ?? null;
}

/** Enabled person admins: the only ones who can actually run a workspace. */
async function adminCount(db: DbOrTx, workspaceId: string): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			and(
				eq(memberships.workspaceId, workspaceId),
				eq(memberships.role, "admin"),
				eq(users.kind, "person"),
				isNull(users.disabledAt),
			),
		);
	return row?.n ?? 0;
}

type Target = NonNullable<Awaited<ReturnType<typeof findMembership>>>;

/** Whether `target` is itself an enabled person admin and the only one left. */
async function isLastAdmin(db: DbOrTx, workspaceId: string, target: Target) {
	const counts =
		target.membership.role === "admin" &&
		target.user.kind === "person" &&
		target.user.disabledAt === null;
	return counts && (await adminCount(db, workspaceId)) <= 1;
}

async function teamIdsOf(db: DbOrTx, workspaceId: string, userId: string) {
	const rows = await db
		.select({ id: teams.id })
		.from(teamMembers)
		.innerJoin(teams, eq(teams.id, teamMembers.teamId))
		.where(
			and(eq(teams.workspaceId, workspaceId), eq(teamMembers.userId, userId)),
		)
		.orderBy(asc(teams.name), asc(teams.id));
	return rows.map((r) => r.id);
}

/** Removes the person from every team of this workspace. */
async function dropTeamRows(db: DbOrTx, workspaceId: string, userId: string) {
	await db
		.delete(teamMembers)
		.where(
			and(
				eq(teamMembers.userId, userId),
				inArray(
					teamMembers.teamId,
					db
						.select({ id: teams.id })
						.from(teams)
						.where(eq(teams.workspaceId, workspaceId)),
				),
			),
		);
}

/**
 * Revokes every token and OAuth authorization the person holds for this
 * workspace and spends their refresh tokens. Leaving is final for them: coming
 * back later (a new invitation, the same account) never revives a grant.
 */
async function revokeGrantsIn(
	db: DbOrTx,
	now: number,
	workspaceId: string,
	userId: string,
) {
	const revoked = await db
		.update(apiTokens)
		.set({ revokedAt: now })
		.where(
			and(
				eq(apiTokens.userId, userId),
				eq(apiTokens.workspaceId, workspaceId),
				isNull(apiTokens.revokedAt),
			),
		)
		.returning({ id: apiTokens.id });
	if (revoked.length === 0) return;
	await db
		.update(oauthRefresh)
		.set({ usedAt: now })
		.where(
			and(
				inArray(
					oauthRefresh.tokenId,
					revoked.map((r) => r.id),
				),
				isNull(oauthRefresh.usedAt),
			),
		);
}

/**
 * Deletes the membership, the person's team rows and their direct project
 * grants in this workspace (a returning guest must not inherit old grants),
 * and revokes their tokens and OAuth authorizations there. Their personal
 * saved views go; the shared ones stay with no owner. The caller announces
 * the change (`announceMember` reaches the person's own connections).
 */
async function dropMember(
	db: DbOrTx,
	now: number,
	workspaceId: string,
	userId: string,
) {
	await revokeGrantsIn(db, now, workspaceId, userId);
	await dropTeamRows(db, workspaceId, userId);
	await dropViewsOf(db, workspaceId, userId);
	await db
		.delete(projectMembers)
		.where(
			and(
				eq(projectMembers.userId, userId),
				inArray(
					projectMembers.projectId,
					db
						.select({ id: projects.id })
						.from(projects)
						.where(eq(projects.workspaceId, workspaceId)),
				),
			),
		);
	await db
		.delete(memberships)
		.where(
			and(
				eq(memberships.workspaceId, workspaceId),
				eq(memberships.userId, userId),
			),
		);
}

export async function listMembers(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<MemberDTO[]> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "member.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select({ membership: memberships, user: users })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(eq(memberships.workspaceId, ws.id))
		.orderBy(asc(users.name), asc(users.id));
	const links = await ctx.db
		.select({ teamId: teamMembers.teamId, userId: teamMembers.userId })
		.from(teamMembers)
		.innerJoin(teams, eq(teams.id, teamMembers.teamId))
		.where(eq(teams.workspaceId, ws.id))
		.orderBy(asc(teams.name), asc(teams.id));
	// A token learns who is in the workspace, not their e-mail addresses.
	const hideEmail = actor.kind === "user" && actor.token !== undefined;
	return rows.map((r) => {
		const dto = toMemberDTO(
			r.user,
			r.membership,
			links.filter((l) => l.userId === r.user.id).map((l) => l.teamId),
		);
		return hideEmail ? { ...dto, user: { ...dto.user, email: null } } : dto;
	});
}

export async function updateMember(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	userId: string,
	input: UpdateMemberInput,
): Promise<MemberDTO> {
	const { role } = parseInput(UpdateMemberInputSchema, input);
	return runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"member.manage",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		const target = await findMembership(tx, ws.id, userId);
		if (!target) throw notAMember();
		if (role === "admin" && target.user.kind === "agent")
			throw new OcicatError(
				"validation",
				{
					es: "Un agente no puede ser administrador",
					en: "An agent cannot be an administrator",
				},
				{ field: "role", valid: ["member", "guest"] },
			);
		if (role !== "admin" && (await isLastAdmin(tx, ws.id, target)))
			throw lastAdmin();
		if (target.membership.role !== role) {
			await tx
				.update(memberships)
				.set({ role })
				.where(
					and(
						eq(memberships.workspaceId, ws.id),
						eq(memberships.userId, userId),
					),
				);
			// Guests cannot be in teams.
			if (role === "guest") await dropTeamRows(tx, ws.id, userId);
			announceMember(tx, ctx, actor, ws.id, userId);
			await recordAdminEvent(ctx, tx, actor, {
				kind: "member.role_changed",
				workspaceId: ws.id,
				projectId: null,
				targetId: userId,
				data: { role, from: target.membership.role },
			});
		}
		return toMemberDTO(
			target.user,
			{ ...target.membership, role },
			await teamIdsOf(tx, ws.id, userId),
		);
	});
}

export async function removeMember(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	userId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"member.manage",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		const target = await findMembership(tx, ws.id, userId);
		if (!target) throw notAMember();
		if (await isLastAdmin(tx, ws.id, target)) throw lastAdmin();
		await dropMember(tx, ctx.now(), ws.id, userId);
		announceMember(tx, ctx, actor, ws.id, userId);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "member.removed",
			workspaceId: ws.id,
			projectId: null,
			targetId: userId,
			data: { role: target.membership.role },
		});
	});
}

export async function leaveWorkspace(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<void> {
	// Leaving is the person's own decision: a token never does it, whatever its scope.
	if (actor.kind === "user" && actor.token) {
		const ws = await resolveWorkspace(ctx.db, wsRef);
		if (ws.id !== actor.token.workspaceId) throw workspaceNotFound();
		assertNoToken(actor);
	}
	await runTx(ctx, async (tx) => {
		const user = await requireUser(tx, actor);
		const ws = await resolveWorkspace(tx, wsRef);
		const mine = await findMembership(tx, ws.id, user.id);
		if (!mine) throw workspaceNotFound();
		if (await isLastAdmin(tx, ws.id, mine)) throw lastAdmin();
		await dropMember(tx, ctx.now(), ws.id, user.id);
		announceMember(tx, ctx, actor, ws.id, user.id);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "member.left",
			workspaceId: ws.id,
			projectId: null,
			targetId: user.id,
			data: { role: mine.membership.role },
		});
	});
}

/** Where a person's screens may be open: their workspaces, or every one for an installation admin (who can look at any). */
async function watchedWorkspacesOf(
	tx: Tx,
	user: { id: string; isInstanceAdmin: boolean },
): Promise<string[]> {
	return user.isInstanceAdmin
		? allWorkspaceIds(tx)
		: workspaceIdsOfUser(tx, user.id);
}

export async function setUserDisabled(
	ctx: Ctx,
	actor: Actor,
	userId: string,
	disabled: boolean,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", { type: "instance" }, tx);
		if (disabled && actor.kind === "user" && actor.userId === userId)
			throw new OcicatError("conflict", {
				es: "No puedes desactivar tu propia cuenta",
				en: "You cannot disable your own account",
			});
		const [target] = await tx
			.select()
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (!target)
			throw new OcicatError("not_found", {
				es: "No encontramos a esa persona",
				en: "We could not find that person",
			});
		if (!disabled) {
			await tx
				.update(users)
				.set({ disabledAt: null })
				.where(eq(users.id, userId));
			if (target.disabledAt !== null) {
				// Credentials, invitations and the tokens it made for agents end for
				// good when an account is disabled; any left from before (an older
				// version kept them) end now.
				await revokeCredentials(ctx, tx, userId, { actor });
				await revokeInvitationsBy(ctx, tx, userId, actor);
				await revokeTokensIssuedBy(ctx, tx, userId, actor);
				announceAccessOf(
					tx,
					ctx,
					actor,
					await watchedWorkspacesOf(tx, target),
					userId,
				);
				await recordAdminEvent(ctx, tx, actor, {
					kind: "user.enabled",
					workspaceId: null,
					projectId: null,
					targetId: userId,
					data: {},
				});
			}
			return;
		}
		if (target.isInstanceAdmin && target.disabledAt === null) {
			const [row] = await tx
				.select({ n: count() })
				.from(users)
				.where(and(eq(users.isInstanceAdmin, true), isNull(users.disabledAt)));
			if ((row?.n ?? 0) <= 1)
				throw new OcicatError("conflict", {
					es: "La instalación necesita al menos un administrador",
					en: "The installation needs at least one administrator",
				});
		}
		if (target.disabledAt === null)
			await tx
				.update(users)
				.set({ disabledAt: ctx.now() })
				.where(eq(users.id, userId));
		// For good: enabling the account later revives none of them. Links
		// they handed over as an admin, their pending invitations and the tokens
		// they made for agents go with their rights.
		await revokeCredentials(ctx, tx, userId, { actor });
		await revokeInvitationsBy(ctx, tx, userId, actor);
		await revokeTokensIssuedBy(ctx, tx, userId, actor);
		if (target.disabledAt === null) {
			announceAccessOf(
				tx,
				ctx,
				actor,
				await watchedWorkspacesOf(tx, target),
				userId,
			);
			await recordAdminEvent(ctx, tx, actor, {
				kind: "user.disabled",
				workspaceId: null,
				projectId: null,
				targetId: userId,
				data: {},
			});
		}
	});
}
