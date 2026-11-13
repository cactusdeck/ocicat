import type {
	ActorVia,
	TaskEventDTO,
	TaskEventKind,
} from "@cactusdeck/pulso-shared";
import type { Actor, Ctx } from "../ctx";
import type { taskEvents } from "../db/schema";
import { taskEvents as taskEventsTable } from "../db/schema";
import type { Tx } from "../db/types";

export type EventInput = { kind: TaskEventKind; data: Record<string, unknown> };

/** Where a change came from: the surface of a user actor, `system` otherwise. */
export function actorVia(actor: Actor): ActorVia {
	return actor.kind === "user" ? actor.via : "system";
}

/**
 * Appends history rows for a task, inside the transaction that changed it.
 * Every service that changes a task calls this with the same `tx`.
 */
export async function recordEvents(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	taskId: string,
	events: EventInput[],
): Promise<void> {
	if (events.length === 0) return;
	const now = ctx.now();
	await tx.insert(taskEventsTable).values(
		events.map((e) => ({
			id: ctx.newId(),
			taskId,
			actorId: actor.kind === "user" ? actor.userId : null,
			via: actorVia(actor),
			kind: e.kind,
			data: JSON.stringify(e.data),
			createdAt: now,
		})),
	);
}

function parseData(json: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(json);
		return typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

export function toTaskEventDTO(
	row: typeof taskEvents.$inferSelect,
): TaskEventDTO {
	return {
		id: row.id,
		taskId: row.taskId,
		actorId: row.actorId,
		via: row.via as ActorVia,
		clientName: row.clientName,
		kind: row.kind as TaskEventKind,
		data: parseData(row.data),
		createdAt: row.createdAt,
	};
}
