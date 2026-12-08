import { PulsoError } from "@cactusdeck/pulso-shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import { milestones } from "../db/schema";
import type { DbOrTx } from "../db/types";

// A leaf module (no service imports): the task services and undo both need
// these rules, and services must not import each other in circles.

/** The most open milestones `details.valid` lists. */
const VALID_LIST_MAX = 50;

/**
 * Checks that `milestoneId` can hold a task of the workspace (null always
 * can): a milestone of that workspace that is not closed. Rejections name
 * `milestoneId` and list the open milestones in `details.valid`; an id of
 * another workspace is rejected exactly like one that does not exist.
 */
export async function assertValidMilestone(
	db: DbOrTx,
	workspaceId: string,
	milestoneId: string | null,
): Promise<void> {
	if (milestoneId === null) return;
	const [milestone] = await db
		.select({
			workspaceId: milestones.workspaceId,
			closedAt: milestones.closedAt,
		})
		.from(milestones)
		.where(eq(milestones.id, milestoneId))
		.limit(1);
	if (
		milestone &&
		milestone.workspaceId === workspaceId &&
		milestone.closedAt === null
	)
		return;
	const open = await db
		.select({ id: milestones.id, name: milestones.name })
		.from(milestones)
		.where(
			and(eq(milestones.workspaceId, workspaceId), isNull(milestones.closedAt)),
		)
		.orderBy(asc(milestones.name), asc(milestones.id))
		.limit(VALID_LIST_MAX);
	throw new PulsoError(
		"validation",
		{
			es: "Ese hito no existe en este espacio o ya está cerrado",
			en: "That milestone does not exist in this workspace or is already closed",
		},
		{ field: "milestoneId", valid: open },
	);
}
