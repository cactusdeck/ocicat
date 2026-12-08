import { PulsoError } from "@cactusdeck/pulso-shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { labels, memberships, users } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { can } from "../policy";
import { type ProjectRow, projectResource } from "./projects";
import { maskEmail, REF_VALID_MAX, type RefOption } from "./refOptions";

// Who may receive a task and which labels it may carry. Tasks, field values,
// templates and undo all check these, so they live apart from all of them.

/**
 * Who may receive tasks of which project, as one call has found it
 * (`userId:projectId` → may). Only for a call that changes no access.
 */
export type AssignableMemo = Map<string, boolean>;

/** Ids among `userIds` who may NOT be assigned: whoever cannot write in the project. */
export async function unassignable(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	userIds: string[],
	known?: AssignableMemo,
): Promise<string[]> {
	const bad: string[] = [];
	for (const userId of userIds) {
		const key = `${userId}:${project.id}`;
		let ok = known?.get(key);
		if (ok === undefined) {
			ok = await can(
				ctx,
				{ kind: "user", userId, via: "web" },
				"project.write",
				projectResource(project),
				db,
			);
			known?.set(key, ok);
		}
		if (!ok) bad.push(userId);
	}
	return bad;
}

/**
 * Enabled members of the project's workspace who may receive its tasks, as
 * `{ id, name, hint }` (the shape every agent error uses), at most 20.
 */
async function assignableOptions(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
): Promise<RefOption[]> {
	const members = await db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			and(
				eq(memberships.workspaceId, project.workspaceId),
				isNull(users.disabledAt),
			),
		)
		.orderBy(asc(users.name), asc(users.id));
	const out: RefOption[] = [];
	for (const m of members) {
		if (out.length >= REF_VALID_MAX) break;
		const ok = await can(
			ctx,
			{ kind: "user", userId: m.id, via: "web" },
			"project.write",
			projectResource(project),
			db,
		);
		if (ok) out.push({ id: m.id, name: m.name, hint: maskEmail(m.email) });
	}
	return out;
}

/**
 * Rejects people who cannot receive tasks of the project (no write access).
 * The error is actionable: `details.field` names the argument and
 * `details.valid` lists who can be assigned.
 */
export async function assertAssignable(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	userIds: string[],
	field = "assigneeIds",
	known?: AssignableMemo,
) {
	const invalid = await unassignable(ctx, db, project, userIds, known);
	if (invalid.length > 0)
		throw new PulsoError(
			"validation",
			{
				es: "Alguna de las personas no puede recibir tareas de este proyecto",
				en: "One of the people cannot be assigned tasks in this project",
			},
			{ field, invalid, valid: await assignableOptions(ctx, db, project) },
		);
}

export async function assertLabelsInWorkspace(
	db: DbOrTx,
	workspaceId: string,
	labelIds: string[],
	field = "labelIds",
) {
	if (labelIds.length === 0) return;
	const found = await db
		.select({ id: labels.id })
		.from(labels)
		.where(
			and(eq(labels.workspaceId, workspaceId), inArray(labels.id, labelIds)),
		);
	if (found.length !== labelIds.length)
		throw new PulsoError(
			"validation",
			{
				es: "Alguna de las etiquetas no existe en este espacio",
				en: "One of the labels does not exist in this workspace",
			},
			{ field },
		);
}
