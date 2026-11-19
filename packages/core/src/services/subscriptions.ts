import {
	type SubscriptionState,
	SubscriptionTarget,
} from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { subscriptions } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { assertNoToken } from "../policy";
import { loadProjectFor } from "./projects";
import { announce } from "./realtime";
import { loadTaskFor } from "./taskReads";
import { requireUser } from "./users";
import { parseInput } from "./validate";

/**
 * Follows (`follow: true`) or unfollows a task or a project for the person
 * acting. Only who can read it (`not_found` otherwise, as for one that does
 * not exist); never with a token. Unfollowing a task stores `muted`, which
 * wins over every automatic follow; unfollowing a project removes its row.
 * The person's other tabs hear a targeted `subscription` event.
 */
export async function setSubscription(
	ctx: Ctx,
	actor: Actor,
	target: SubscriptionTarget,
	follow: boolean,
): Promise<{ state: SubscriptionState }> {
	assertNoToken(actor);
	const { type, id } = parseInput(SubscriptionTarget, target);
	return runTx(ctx, async (tx) => {
		let project: { id: string; workspaceId: string };
		let taskId: string | null = null;
		if (type === "task") {
			const loaded = await loadTaskFor(ctx, actor, id, "project.read", tx);
			project = loaded.project;
			taskId = loaded.task.id;
		} else project = await loadProjectFor(ctx, actor, id, "project.read", tx);
		const userId = (await requireUser(tx, actor)).id;
		const key = and(
			eq(subscriptions.userId, userId),
			eq(subscriptions.targetType, type),
			eq(subscriptions.targetId, id),
		);
		let state: SubscriptionState;
		if (type === "project" && !follow) {
			await tx.delete(subscriptions).where(key);
			state = "none";
		} else {
			state = follow ? "following" : "muted";
			await tx
				.insert(subscriptions)
				.values({
					userId,
					targetType: type,
					targetId: id,
					state,
					createdAt: ctx.now(),
				})
				.onConflictDoUpdate({
					target: [
						subscriptions.userId,
						subscriptions.targetType,
						subscriptions.targetId,
					],
					set: { state },
				});
		}
		announce(
			tx,
			{
				type: "subscription",
				workspaceId: project.workspaceId,
				projectId: project.id,
				taskId,
				at: ctx.now(),
			},
			userId,
		);
		return { state };
	});
}

/**
 * Leaves `following` rows on a task for people who just created it, were
 * assigned, commented or were mentioned, inside the change's transaction. A
 * row already there (`following` or `muted`) is kept: nothing automatic
 * undoes "Dejar de seguir".
 */
export async function autoFollow(
	ctx: Ctx,
	tx: Tx,
	userIds: (string | null)[],
	taskId: string,
): Promise<void> {
	const ids = [
		...new Set(userIds.filter((u): u is string => typeof u === "string")),
	];
	if (ids.length === 0) return;
	const now = ctx.now();
	await tx
		.insert(subscriptions)
		.values(
			ids.map((userId) => ({
				userId,
				targetType: "task" as const,
				targetId: taskId,
				state: "following" as const,
				createdAt: now,
			})),
		)
		.onConflictDoNothing();
}
