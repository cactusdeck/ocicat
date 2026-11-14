import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { agentWebhooks, users, webhookDeliveries } from "../db/schema";
import type { Tx } from "../db/types";
import type { ProjectRow } from "./projects";
import type { TaskRow } from "./taskReads";

/**
 * Queues a wake-up POST for each agent in `userIds` that has a webhook and is
 * enabled, in the transaction that assigned them (so a rollback leaves no row
 * and a restart loses nothing). The body carries references only, never
 * content; the delivery loop (webhooks) sends it, signs it and retries it.
 * An agent that assigned itself is not woken: it already knows.
 */
export async function queueAgentWakeups(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	task: Pick<TaskRow, "id" | "number">,
	project: Pick<ProjectRow, "id" | "workspaceId" | "key">,
	userIds: string[],
): Promise<void> {
	const wanted = userIds.filter(
		(id) => !(actor.kind === "user" && actor.userId === id),
	);
	if (wanted.length === 0) return;
	const agents = await tx
		.select({ id: users.id })
		.from(users)
		.innerJoin(agentWebhooks, eq(agentWebhooks.userId, users.id))
		.where(
			and(
				inArray(users.id, wanted),
				eq(users.kind, "agent"),
				isNull(users.disabledAt),
			),
		);
	const now = ctx.now();
	const rows = agents.map((u) => ({
		id: ctx.newId(),
		userId: u.id,
		taskId: task.id,
		body: JSON.stringify({
			event: "task.assigned",
			taskId: task.id,
			ref: `${project.key}-${task.number}`,
			projectId: project.id,
			workspaceId: project.workspaceId,
			actorId: actor.kind === "user" ? actor.userId : null,
			at: now,
		}),
		attempt: 0,
		nextAt: now,
		state: "pending" as const,
	}));
	if (rows.length > 0) await tx.insert(webhookDeliveries).values(rows);
}
