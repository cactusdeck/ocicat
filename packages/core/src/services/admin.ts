import {
	type AdminUserDTO,
	type AdminWorkspaceDTO,
	OcicatError,
	type SetInstanceAdminInput,
	SetInstanceAdminInput as SetInstanceAdminInputSchema,
} from "@ocicat/shared";
import { and, asc, count, eq, isNull, max } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	memberships,
	projects,
	sessions,
	users,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { dropResetsIssuedBy } from "./credentials";
import { toMeUserDTO, toWorkspaceDTO } from "./mappers";
import { createPasswordResetLink } from "./passwordReset";
import { allWorkspaceIds, announceAccessOf, announceMember } from "./realtime";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const INSTANCE = { type: "instance" } as const;

function toAdminUserDTO(
	row: typeof users.$inferSelect,
	extra: { lastSeenAt: number | null; workspaceCount: number },
): AdminUserDTO {
	// The person's own notification preferences are not the admin's business.
	const { notifyPrefs: _, ...user } = toMeUserDTO(row);
	return { ...user, createdAt: row.createdAt, ...extra };
}

/** People and agents of the whole installation, by name. Instance admins only. */
export async function listInstanceUsers(
	ctx: Ctx,
	actor: Actor,
): Promise<AdminUserDTO[]> {
	await assertCan(ctx, actor, "instance.manage", INSTANCE);
	const [rows, seen, counts] = await Promise.all([
		ctx.db.select().from(users).orderBy(asc(users.name), asc(users.id)),
		ctx.db
			.select({ userId: sessions.userId, at: max(sessions.lastSeenAt) })
			.from(sessions)
			.groupBy(sessions.userId),
		ctx.db
			.select({ userId: memberships.userId, n: count() })
			.from(memberships)
			.groupBy(memberships.userId),
	]);
	const seenBy = new Map(seen.map((r) => [r.userId, r.at]));
	const countBy = new Map(counts.map((r) => [r.userId, r.n]));
	return rows.map((u) =>
		toAdminUserDTO(u, {
			lastSeenAt: seenBy.get(u.id) ?? null,
			workspaceCount: countBy.get(u.id) ?? 0,
		}),
	);
}

export async function setInstanceAdmin(
	ctx: Ctx,
	actor: Actor,
	userId: string,
	input: SetInstanceAdminInput,
): Promise<AdminUserDTO> {
	// Permission before input, so a bad body never tells a non-admin anything.
	await assertCan(ctx, actor, "instance.manage", INSTANCE);
	const { isInstanceAdmin } = parseInput(SetInstanceAdminInputSchema, input);
	return runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", INSTANCE, tx);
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
		if (isInstanceAdmin && target.kind !== "person")
			throw new OcicatError(
				"validation",
				{
					es: "Un agente no puede administrar la instalación",
					en: "An agent cannot administer the installation",
				},
				{ field: "userId" },
			);
		if (isInstanceAdmin && target.disabledAt !== null)
			throw new OcicatError(
				"validation",
				{
					es: "Una cuenta desactivada no puede administrar la instalación",
					en: "A disabled account cannot administer the installation",
				},
				{ field: "userId" },
			);
		let current = target;
		if (target.isInstanceAdmin !== isInstanceAdmin) {
			if (!isInstanceAdmin && target.disabledAt === null) {
				const [row] = await tx
					.select({ n: count() })
					.from(users)
					.where(
						and(
							eq(users.isInstanceAdmin, true),
							eq(users.kind, "person"),
							isNull(users.disabledAt),
						),
					);
				if ((row?.n ?? 0) <= 1)
					throw new OcicatError("conflict", {
						es: "La instalación necesita al menos un administrador",
						en: "The installation needs at least one administrator",
					});
			}
			await tx
				.update(users)
				.set({ isInstanceAdmin })
				.where(eq(users.id, userId));
			current = { ...target, isInstanceAdmin };
			// Reset links they made as installation admin go with the role.
			if (!isInstanceAdmin) await dropResetsIssuedBy(tx, userId);
			// An instance admin reads every workspace: tell them in each one.
			announceAccessOf(tx, ctx, actor, await allWorkspaceIds(tx), userId);
			await recordAdminEvent(ctx, tx, actor, {
				kind: "instance_admin.changed",
				workspaceId: null,
				projectId: null,
				targetId: userId,
				data: { isInstanceAdmin },
			});
		}
		const [seen] = await tx
			.select({ at: max(sessions.lastSeenAt) })
			.from(sessions)
			.where(eq(sessions.userId, userId));
		const [mine] = await tx
			.select({ n: count() })
			.from(memberships)
			.where(eq(memberships.userId, userId));
		return toAdminUserDTO(current, {
			lastSeenAt: seen?.at ?? null,
			workspaceCount: mine?.n ?? 0,
		});
	});
}

/** Every workspace with its size and how many enabled people administer it. */
export async function listInstanceWorkspaces(
	ctx: Ctx,
	actor: Actor,
): Promise<AdminWorkspaceDTO[]> {
	await assertCan(ctx, actor, "instance.manage", INSTANCE);
	const [rows, members, admins, projs] = await Promise.all([
		ctx.db
			.select()
			.from(workspaces)
			.orderBy(asc(workspaces.name), asc(workspaces.id)),
		ctx.db
			.select({ id: memberships.workspaceId, n: count() })
			.from(memberships)
			.groupBy(memberships.workspaceId),
		ctx.db
			.select({ id: memberships.workspaceId, n: count() })
			.from(memberships)
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(memberships.role, "admin"),
					eq(users.kind, "person"),
					isNull(users.disabledAt),
				),
			)
			.groupBy(memberships.workspaceId),
		ctx.db
			.select({ id: projects.workspaceId, n: count() })
			.from(projects)
			.groupBy(projects.workspaceId),
	]);
	const by = (list: { id: string; n: number }[]) =>
		new Map(list.map((r) => [r.id, r.n]));
	const memberBy = by(members);
	const adminBy = by(admins);
	const projectBy = by(projs);
	return rows.map((w) => ({
		workspace: toWorkspaceDTO(w),
		memberCount: memberBy.get(w.id) ?? 0,
		activeAdminCount: adminBy.get(w.id) ?? 0,
		projectCount: projectBy.get(w.id) ?? 0,
	}));
}

/** The caller becomes admin of the workspace (joins, or has their role raised). */
export async function claimWorkspaceAdmin(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		await assertCan(ctx, actor, "instance.manage", INSTANCE, tx);
		const me = await requireUser(tx, actor);
		if (me.kind !== "person")
			throw new OcicatError("validation", {
				es: "Un agente no puede administrar el espacio",
				en: "An agent cannot administer the workspace",
			});
		const ws = await resolveWorkspace(tx, wsRef);
		const [existing] = await tx
			.select()
			.from(memberships)
			.where(
				and(eq(memberships.workspaceId, ws.id), eq(memberships.userId, me.id)),
			)
			.limit(1);
		if (existing?.role === "admin") return;
		if (!existing) {
			await tx.insert(memberships).values({
				workspaceId: ws.id,
				userId: me.id,
				role: "admin",
				createdAt: ctx.now(),
			});
		} else {
			await tx
				.update(memberships)
				.set({ role: "admin" })
				.where(
					and(
						eq(memberships.workspaceId, ws.id),
						eq(memberships.userId, me.id),
					),
				);
		}
		announceMember(tx, ctx, actor, ws.id, me.id);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "workspace.claimed",
			workspaceId: ws.id,
			projectId: null,
			targetId: me.id,
			data: { from: existing?.role ?? null },
		});
	});
}

/**
 * Reset link for any person of the installation, shown once to the instance
 * admin. Same rules and same hashing outside transactions as the plan-01 flow;
 * the gate in front keeps workspace admins out of this installation-wide door.
 */
export async function createUserResetLink(
	ctx: Ctx,
	actor: Actor,
	userId: string,
): Promise<{ url: string }> {
	await assertCan(ctx, actor, "instance.manage", INSTANCE);
	// The reset rules are laxer (workspace admins may reset their own people),
	// so the instance role is required again inside the writing transaction.
	return createPasswordResetLink(ctx, actor, userId, {
		instanceAdminOnly: true,
	});
}
