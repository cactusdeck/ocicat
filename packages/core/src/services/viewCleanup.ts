import { and, eq } from "drizzle-orm";
import { views } from "../db/schema";
import type { DbOrTx } from "../db/types";

/**
 * Cleanup when a person leaves a workspace (internal, not exported by the package; call inside the transaction that
 * removes them): their personal views go, the shared ones stay ownerless.
 */
export async function dropViewsOf(
	db: DbOrTx,
	workspaceId: string,
	userId: string,
): Promise<void> {
	const mine = and(
		eq(views.workspaceId, workspaceId),
		eq(views.ownerId, userId),
	);
	await db.delete(views).where(and(mine, eq(views.shared, false)));
	await db.update(views).set({ ownerId: null }).where(mine);
}
