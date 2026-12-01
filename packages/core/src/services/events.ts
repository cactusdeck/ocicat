import type {
	ActorVia,
	LabelRemovedEventData,
	StatusEventData,
	StatusEventSource,
	TaskEventDTO,
	TaskEventKind,
} from "@cactusdeck/pulso-shared";
import { PulsoError } from "@cactusdeck/pulso-shared";
import type { Actor, Ctx } from "../ctx";
import { taskEvents } from "../db/schema";
import type { Tx } from "../db/types";
import { queueAfterCommitListeners, txCtx } from "../extensions";
import { newOrderedId } from "./orderedId";
import { queueTaskWebhooks } from "./webhookEvents";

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
	source?: StatusEventSource,
): EventInput {
	const data: StatusEventData = {
		from: from.id,
		to: to.id,
		fromName: from.name,
		toName: to.name,
		...(fromCompletedAt !== undefined ? { fromCompletedAt } : {}),
		...(source ? { source } : {}),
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

/**
 * The id of one system run (`Actor.runId`): the id of the extension (or of the part of Pulso)
 * that runs it, `:`, and up to 160 characters of its own. An agent session never has a `:`
 * (`<prefix>.mcp-…` or `<prefix>.<name>`), so the two never meet in `agent_session_id`.
 */
export const SYSTEM_RUN_ID = /^[a-z][a-z0-9]{1,30}:[A-Za-z0-9._:-]{1,160}$/;

/**
 * Why a write with a system run id of another shape than `SYSTEM_RUN_ID` failed: the stable
 * `details.reason` of its `validation` error, which survives the rebuild of what an extension's
 * listener throws (`readableError`), so the extension can tell it apart.
 */
export const BAD_RUN_ID = "bad_run_id";

/**
 * Token, client and agent session of an actor, as the history columns store them. A system
 * actor's `runId` is stored as the session; one of another shape throws a `validation` error with
 * `details.reason` `BAD_RUN_ID` (a programming error), so the write that carried it is rolled back.
 */
export function eventOrigin(actor: Actor): {
	tokenId: string | null;
	tokenName: string | null;
	clientName: string | null;
	agentSessionId: string | null;
} {
	if (actor.kind !== "user") {
		if (actor.runId !== undefined && !SYSTEM_RUN_ID.test(actor.runId))
			throw new PulsoError(
				"validation",
				"A system run id must look like `<extension id>:<id of the run>`",
				{ field: "runId", reason: BAD_RUN_ID },
			);
		return {
			tokenId: null,
			tokenName: null,
			clientName: actor.clientName ?? null,
			agentSessionId: actor.runId ?? null,
		};
	}
	return {
		tokenId: actor.token?.id ?? null,
		tokenName: actor.token?.name ?? null,
		clientName: actor.token?.clientName ?? null,
		agentSessionId: actor.agentSessionId ?? null,
	};
}

const CHUNK = 500;

export { newOrderedId };

export interface RecordOptions {
	/** `false`: these changes reach no workspace webhook (an import). */
	webhooks?: false;
	/** When the events happened, if not now (an import keeps the original dates). */
	at?: number;
	/** The tasks come from an import: extension listeners are told so. */
	imported?: true;
}

/** One task's events; `at` (an import's original date) wins over `opts.at` for them. */
export type TaskEventsEntry = {
	taskId: string;
	events: EventInput[];
	at?: number;
};

/**
 * Appends history rows for many tasks at once, inside the transaction that
 * changed them. Rows go in multi-row inserts of at most 500, so a bulk change
 * never costs one statement per task nor an unbounded one. Then the
 * extension listeners (`ctx.hooks.taskEvents`) run in the same transaction,
 * and the same events queue the workspace webhooks they concern
 * (`queueTaskWebhooks`) unless `opts.webhooks` is `false`. The `afterCommit`
 * listeners get the entries once the transaction commits.
 */
export async function recordTaskEvents(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	entries: TaskEventsEntry[],
	opts: RecordOptions = {},
): Promise<void> {
	// Read once: an extension swaps these lists, never edits them in place.
	const { taskEvents: listeners, afterCommit } = ctx.hooks;
	const now = opts.at ?? ctx.now();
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
			createdAt: entry.at ?? now,
		})),
	);
	for (let i = 0; i < rows.length; i += CHUNK)
		await tx.insert(taskEvents).values(rows.slice(i, i + CHUNK));
	if (rows.length > 0 && (listeners.length > 0 || afterCommit.length > 0)) {
		const imported = opts.imported ? ({ imported: true } as const) : {};
		const args = { ctx: txCtx(ctx, tx), tx, actor, entries, ...imported };
		for (const listener of listeners) await listener(args);
		queueAfterCommitListeners(ctx, tx, afterCommit, {
			kind: "task",
			entries,
			actor,
			...imported,
		});
	}
	if (opts.webhooks !== false) await queueTaskWebhooks(ctx, tx, actor, entries);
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
