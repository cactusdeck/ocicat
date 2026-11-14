import type { TaskClaimDTO } from "@cactusdeck/pulso-shared";
import { and, eq, gt, inArray } from "drizzle-orm";
import { taskClaims, users } from "../db/schema";
import type { DbOrTx, Tx } from "../db/types";

const CHUNK = 500;

/**
 * Live claims of the given tasks. A claim counts only while `expiresAt > now`:
 * expiry is lazy, nothing sweeps the table, and a stale row is overwritten by
 * the next `claimTask`.
 */
export async function activeClaims(
	db: DbOrTx,
	taskIds: string[],
	now: number,
): Promise<Map<string, TaskClaimDTO>> {
	const out = new Map<string, TaskClaimDTO>();
	for (let i = 0; i < taskIds.length; i += CHUNK) {
		const rows = await db
			.select({
				taskId: taskClaims.taskId,
				userId: taskClaims.userId,
				name: users.name,
				expiresAt: taskClaims.expiresAt,
			})
			.from(taskClaims)
			.innerJoin(users, eq(users.id, taskClaims.userId))
			.where(
				and(
					inArray(taskClaims.taskId, taskIds.slice(i, i + CHUNK)),
					gt(taskClaims.expiresAt, now),
				),
			);
		for (const r of rows)
			out.set(r.taskId, {
				userId: r.userId,
				name: r.name,
				expiresAt: r.expiresAt,
			});
	}
	return out;
}

/** Puts `claim` on each summary whose task is held (mutates and returns the list). */
export async function withClaims<T extends { id: string; claim?: unknown }>(
	db: DbOrTx,
	items: T[],
	now: number,
): Promise<T[]> {
	if (items.length === 0) return items;
	const claims = await activeClaims(
		db,
		items.map((t) => t.id),
		now,
	);
	for (const item of items) {
		const claim = claims.get(item.id);
		if (claim) item.claim = claim;
	}
	return items;
}

/**
 * The one helper that drops claims when a task closes or goes away. Called by
 * `moveTask`, `updateTask`, `deleteTask` and the status replacement/recategorize
 * paths, so a done, canceled or deleted task is never shown as taken.
 */
export async function releaseClaims(tx: Tx, taskIds: string[]): Promise<void> {
	for (let i = 0; i < taskIds.length; i += CHUNK)
		await tx
			.delete(taskClaims)
			.where(inArray(taskClaims.taskId, taskIds.slice(i, i + CHUNK)));
}

/** `releaseClaims` when `category` is a closing one (done or canceled). */
export async function releaseClaimsIfClosing(
	tx: Tx,
	taskIds: string[],
	category: string,
): Promise<void> {
	if (category === "done" || category === "canceled")
		await releaseClaims(tx, taskIds);
}
