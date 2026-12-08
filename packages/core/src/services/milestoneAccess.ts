import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import { milestones } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { can } from "../policy";

export type MilestoneRow = typeof milestones.$inferSelect;

export const milestoneNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese hito",
		en: "We could not find that milestone",
	});

/** Whether the person sees milestones at all: members and admins do, guests do not. */
export function canSeeMilestones(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	db: DbOrTx = ctx.db,
): Promise<boolean> {
	return can(
		ctx,
		actor,
		"milestone.read",
		{ type: "workspace", workspaceId },
		db,
	);
}

/**
 * Whoever may not read milestones (a guest, a stranger) gets the same
 * `not_found` as for an id that does not exist; someone who reads but may not
 * manage gets `forbidden`.
 */
export async function assertMilestoneAccess(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	action: Extract<Action, "milestone.read" | "milestone.manage">,
	db: DbOrTx = ctx.db,
): Promise<void> {
	if (!(await canSeeMilestones(ctx, actor, workspaceId, db)))
		throw milestoneNotFound();
	if (
		action === "milestone.manage" &&
		!(await can(ctx, actor, action, { type: "workspace", workspaceId }, db))
	)
		throw new PulsoError("forbidden", {
			es: "No tienes permiso para hacer esto",
			en: "You don't have permission to do this",
		});
}

/** Loads a milestone and checks `action` on its workspace: LA puerta a un hito. */
export async function loadMilestoneFor(
	ctx: Ctx,
	actor: Actor,
	milestoneId: string,
	action: Extract<Action, "milestone.read" | "milestone.manage">,
	db: DbOrTx = ctx.db,
): Promise<MilestoneRow> {
	const [milestone] = await db
		.select()
		.from(milestones)
		.where(eq(milestones.id, milestoneId))
		.limit(1);
	if (!milestone) throw milestoneNotFound();
	await assertMilestoneAccess(ctx, actor, milestone.workspaceId, action, db);
	return milestone;
}
