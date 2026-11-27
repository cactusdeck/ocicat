import { and, asc, eq, notLike } from "drizzle-orm";
import type { Ctx } from "../ctx";
import {
	commentReactions,
	comments,
	taskAssignees,
	taskClaims,
	taskEvents,
	taskFieldValues,
	taskLabels,
	taskRelations,
	tasks,
	webhookDeliveries,
	webhookEventDeliveries,
} from "../db/schema";
import { afterCommitIdle } from "../db/tx";
import type { AfterCommitEvent } from "../extensions";
import type { TaskEventsEntry } from "../services/events";
import { expectDefined } from "./fixtures";

// What the equivalence battery compares after an undo: `dumpUndoState`, and
// the bookkeeping `buildBatteryWorld` leaves for it.

/** The agent session every battery world uses. */
export const BATTERY_SESSION = "S1";

/** Everything an undo may change, normalized (see `dumpUndoState`). */
export interface UndoDump {
	tables: Record<string, unknown[]>;
	batches: unknown[];
	listener: unknown[];
}

type WorldBook = {
	/** The first `b-<n>` the undo may make. */
	firstNew: number;
	/** What the `afterCommit` listener heard (C3). */
	heard: AfterCommitEvent[];
	/** The ctx's live batches. */
	batches: unknown[][];
};

const worlds = new WeakMap<object, WorldBook>();

/** Called by `buildBatteryWorld` once the world is ready to be undone. */
export function registerBatteryWorld(ctx: Ctx, book: WorldBook): void {
	worlds.set(ctx, book);
}

/** `newOrderedId`'s process-wide prefix: two worlds of one process differ in it. */
export const ORDERED_PREFIX = /^[0-9a-z]{10}-(?=b-\d{8}$)/;
const MADE_ID = /^b-(\d{8})$/;

/**
 * What an undo may change in `ctx`'s world (built by `buildBatteryWorld`):
 * the tables of the contract, the live batches and what the `afterCommit`
 * listener heard (all of it, concatenated: C3), normalized —
 * - `newOrderedId`'s prefix is dropped (`^[0-9a-z]{10}-`);
 * - the history events the undo wrote become `new#k`, numbered by
 *   `(createdAt, id)` (C10), and so does every `undone_by`/`undoOf` to them;
 * - the history keeps its order `(createdAt, id)` for the events that matter
 *   to an undo (the session's, the undo's, and those an `undone_by` or
 *   `undoOf` names); the rest (other people's changes) compare as a set
 *   without ids, since a service writing several rows in one statement may
 *   hand out its ids in the order of a query without ORDER BY;
 * - relations are named by `(from, to, type)`, never by id;
 * - the agents' deliveries the undo queued compare as a set without ids (their
 *   creation order is not part of the contract);
 * - the workspace webhooks' deliveries the undo queued are one per (webhook,
 *   task, event) with the union of their `changes` (C2), without ids; the
 *   earlier ones without ids too;
 * - a run of per-project live events compares as a set (`projectRunsAsSets`);
 * - the listener's events keep their `id` only where an `undone_by` points
 *   (one call for the whole undo: `withLinkedIdsOnly`).
 */
export async function dumpUndoState(ctx: Ctx): Promise<UndoDump> {
	const world = expectDefined(worlds.get(ctx), "a battery world");
	await afterCommitIdle(ctx);
	const made = (id: string) => {
		const m = MADE_ID.exec(id.replace(ORDERED_PREFIX, ""));
		return m !== null && Number(m[1]) >= world.firstNew;
	};
	const byOrder = <T extends { id: string }>(rows: T[], at: (r: T) => number) =>
		[...rows].sort((a, b) =>
			at(a) !== at(b) ? at(a) - at(b) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
		);

	const [
		taskRows,
		assignees,
		labels,
		relations,
		values,
		commentRows,
		reactions,
		claims,
		deliveries,
		events,
		hookDeliveries,
	] = await Promise.all([
		ctx.db.select().from(tasks),
		ctx.db.select().from(taskAssignees),
		ctx.db.select().from(taskLabels),
		ctx.db.select().from(taskRelations),
		ctx.db.select().from(taskFieldValues),
		ctx.db.select().from(comments),
		ctx.db.select().from(commentReactions),
		ctx.db.select().from(taskClaims),
		ctx.db.select().from(webhookDeliveries),
		ctx.db.select().from(taskEvents),
		ctx.db.select().from(webhookEventDeliveries),
	]);

	const linked = new Set(
		events.flatMap((e) => (e.undoneBy === null ? [] : [e.undoneBy])),
	);
	const names = new Map<string, string>();
	for (const e of byOrder(
		events.filter((e) => made(e.id)),
		(e) => e.createdAt,
	))
		names.set(e.id, `new#${names.size + 1}`);

	const id = (value: string): string =>
		names.get(value) ??
		(made(value) ? "new" : value.replace(ORDERED_PREFIX, ""));
	/** Every string in `value` (JSON text included) with its ids normalized. */
	const norm = (value: unknown): unknown => {
		if (typeof value === "string") {
			if (value.startsWith("{") || value.startsWith("[")) {
				try {
					return { json: norm(JSON.parse(value)) };
				} catch {
					return id(value);
				}
			}
			return id(value);
		}
		if (Array.isArray(value)) return value.map(norm);
		if (value !== null && typeof value === "object")
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [k, norm(v)]),
			);
		return value;
	};
	const sorted = (rows: unknown[]) =>
		rows
			.map(norm)
			.map((r) => JSON.stringify(r))
			.sort()
			.map((r) => JSON.parse(r) as unknown);

	// The events an undo reads or writes keep their place; the others are a set.
	const named = new Set<string>(linked);
	for (const e of events) {
		const undoOf = (() => {
			try {
				return (JSON.parse(e.data) as { undoOf?: unknown }).undoOf;
			} catch {
				return undefined;
			}
		})();
		if (typeof undoOf === "string") named.add(undoOf);
	}
	const anchored = (e: (typeof events)[number]) =>
		e.agentSessionId !== null || made(e.id) || named.has(e.id);

	// Deliveries to the workspace webhooks the undo queued, merged per
	// (webhook, task, event) (C2).
	const merged = new Map<string, Record<string, unknown>>();
	for (const d of hookDeliveries.filter((d) => made(d.id))) {
		const key = `${d.webhookId}|${d.taskId}|${d.event}`;
		const changes =
			d.changes === null ? null : (JSON.parse(d.changes) as string[]);
		const before = merged.get(key);
		const union =
			before?.changes || changes
				? [
						...new Set([
							...((before?.changes as string[] | null) ?? []),
							...(changes ?? []),
						]),
					].sort()
				: null;
		const { id: _id, eventId: _eventId, changes: _changes, ...rest } = d;
		merged.set(key, { ...rest, changes: union });
	}

	return {
		tables: {
			tasks: sorted(taskRows),
			task_assignees: sorted(assignees),
			task_labels: sorted(labels),
			task_relations: sorted(relations.map(({ id: _id, ...r }) => r)),
			task_field_values: sorted(values),
			comments: sorted(commentRows),
			comment_reactions: sorted(reactions),
			task_claims: sorted(claims),
			webhook_deliveries: sorted(
				deliveries.map((d) => (made(d.id) ? { ...d, id: "new" } : d)),
			),
			task_events: byOrder(events.filter(anchored), (e) => e.createdAt).map(
				norm,
			),
			task_events_others: sorted(
				events.filter((e) => !anchored(e)).map(({ id: _id, ...e }) => e),
			),
			webhook_event_deliveries: [
				// Without ids: `queueTaskWebhooks` hands them out in the order of a
				// query without ORDER BY.
				...sorted(
					hookDeliveries
						.filter((d) => !made(d.id))
						.map(({ id: _id, eventId: _eventId, ...d }) => d),
				),
				...sorted([...merged.values()]),
			],
		},
		batches: world.batches.map((b) => projectRunsAsSets(b.map(norm))),
		listener: world.heard.flatMap((e) =>
			e.kind === "task"
				? e.entries.map((entry) => norm(withLinkedIdsOnly(entry, linked)))
				: [norm(e)],
		),
	};
}

/**
 * An entry as the listener heard it, keeping an event's `id` only when some
 * event's `undone_by` points to it. 807e7ab wrote one call per event and set
 * `id` only on the first event of each undo; one call for the whole undo (the
 * owner's decision) fixes every id beforehand, so the history keeps its order.
 * On 807e7ab's entries this changes nothing.
 */
function withLinkedIdsOnly(
	entry: TaskEventsEntry,
	linked: ReadonlySet<string>,
): TaskEventsEntry {
	return {
		...entry,
		events: entry.events.map(({ id, ...event }) =>
			id !== undefined && linked.has(id) ? { ...event, id } : event,
		),
	};
}

/**
 * A run of `project` events in a live batch, sorted: a large undo announces
 * one per project in the order a query without ORDER BY gives (807e7ab's
 * `announceTouched`), which a real PostgreSQL does not keep from one world to
 * the next. Everything else keeps its order.
 */
function projectRunsAsSets(items: unknown[]): unknown[] {
	const out: unknown[] = [];
	let run: string[] = [];
	const flush = () => {
		out.push(...run.sort().map((r) => JSON.parse(r) as unknown));
		run = [];
	};
	for (const item of items) {
		const type = (item as { event?: { type?: string } }).event?.type;
		if (type === "project") run.push(JSON.stringify(item));
		else {
			flush();
			out.push(item);
		}
	}
	flush();
	return out;
}

/** The events of the battery's session (not an undo's), oldest first. */
export async function sessionEventsOf(ctx: Ctx): Promise<
	{
		id: string;
		taskId: string;
		kind: string;
		undoneBy: string | null;
	}[]
> {
	return ctx.db
		.select({
			id: taskEvents.id,
			taskId: taskEvents.taskId,
			kind: taskEvents.kind,
			undoneBy: taskEvents.undoneBy,
		})
		.from(taskEvents)
		.where(
			and(
				eq(taskEvents.agentSessionId, BATTERY_SESSION),
				notLike(taskEvents.data, '%"undoOf"%'),
			),
		)
		.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id));
}
