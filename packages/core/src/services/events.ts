import type {
	ActorVia,
	LabelRemovedEventData,
	StatusEventData,
	TaskEventDTO,
	TaskEventKind,
} from "@cactusdeck/pulso-shared";
import type { Actor, Ctx } from "../ctx";
import { taskEvents } from "../db/schema";
import type { Tx } from "../db/types";

export type EventInput = {
	kind: TaskEventKind;
	data: Record<string, unknown>;
	/** Set when the caller must know the id (undo links the event it undoes to it). */
	id?: string;
};

/** A `status` event; the names are stored so the line survives a rename or a delete. */
export function statusEvent(
	from: { id: string; name: string },
	to: { id: string; name: string },
	fromCompletedAt?: number | null,
): EventInput {
	const data: StatusEventData = {
		from: from.id,
		to: to.id,
		fromName: from.name,
		toName: to.name,
		...(fromCompletedAt !== undefined ? { fromCompletedAt } : {}),
	};
	return { kind: "status", data };
}

/** A `label_removed` event; the name is stored so the line survives the label's deletion. */
export function labelRemovedEvent(label: {
	id: string;
	name: string;
}): EventInput {
	const data: LabelRemovedEventData = { labelId: label.id, name: label.name };
	return { kind: "label_removed", data };
}

/** Where a change came from: the surface of a user actor, `system` otherwise. */
export function actorVia(actor: Actor): ActorVia {
	return actor.kind === "user" ? actor.via : "system";
}

/** Token, client and agent session of an actor, as the history columns store them. */
export function eventOrigin(actor: Actor): {
	tokenId: string | null;
	tokenName: string | null;
	clientName: string | null;
	agentSessionId: string | null;
} {
	if (actor.kind !== "user")
		return {
			tokenId: null,
			tokenName: null,
			clientName: null,
			agentSessionId: null,
		};
	return {
		tokenId: actor.token?.id ?? null,
		tokenName: actor.token?.name ?? null,
		clientName: actor.token?.clientName ?? null,
		agentSessionId: actor.agentSessionId ?? null,
	};
}

const CHUNK = 500;

// Ids that sort in write order: rows written in the same millisecond (one
// service call often writes several) must still list in a stable order. The
// counter only grows within the process; a restart always lands in a later
// millisecond, and `createdAt` is compared before the id.
let sequence = 0;

/** A fresh id that sorts after every id this process made before it. */
export function newOrderedId(ctx: Ctx): string {
	sequence += 1;
	return `${sequence.toString(36).padStart(10, "0")}-${ctx.newId()}`;
}

/**
 * Appends history rows for many tasks at once, inside the transaction that
 * changed them. Rows go in multi-row inserts of at most 500, so a bulk change
 * never costs one statement per task nor an unbounded one.
 */
export async function recordTaskEvents(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	entries: { taskId: string; events: EventInput[] }[],
): Promise<void> {
	const now = ctx.now();
	const actorId = actor.kind === "user" ? actor.userId : null;
	const via = actorVia(actor);
	const origin = eventOrigin(actor);
	const rows = entries.flatMap((entry) =>
		entry.events.map((e) => ({
			id: e.id ?? newOrderedId(ctx),
			taskId: entry.taskId,
			actorId,
			via,
			...origin,
			kind: e.kind,
			data: JSON.stringify(e.data),
			createdAt: now,
		})),
	);
	for (let i = 0; i < rows.length; i += CHUNK)
		await tx.insert(taskEvents).values(rows.slice(i, i + CHUNK));
}

/** Appends history rows for one task; see `recordTaskEvents` for many. */
export function recordEvents(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	taskId: string,
	events: EventInput[],
): Promise<void> {
	return recordTaskEvents(ctx, tx, actor, [{ taskId, events }]);
}

/**
 * Corrupt JSON becomes `{}` here and only here: a history page must never
 * crash on one bad row. Writers always store valid JSON.
 */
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
		tokenName: row.tokenName,
		agentSessionId: row.agentSessionId,
		kind: row.kind as TaskEventKind,
		data: parseData(row.data),
		createdAt: row.createdAt,
	};
}
