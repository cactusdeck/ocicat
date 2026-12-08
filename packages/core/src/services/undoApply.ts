import { PulsoError } from "@cactusdeck/pulso-shared";
import {
	and,
	eq,
	getTableColumns,
	isNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { inJsonList, type JsonRowsColumn, jsonRows } from "../db/dialect";
import {
	comments,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
	webhookDeliveries,
} from "../db/schema";
import type { Tx } from "../db/types";
import { releaseClaims } from "./claims";
import { recordTaskEvents } from "./events";
import { writeFieldValuesSet } from "./fieldValues";
import { announce, commentsEvent, taskEvent } from "./realtime";
import { TASK_COLUMNS, type UndoDecision } from "./undoPlan";
import { queueAgentWakeups } from "./wakeups";

// Writes what `decideUndo` decided, by sets: each table is one statement (or
// two) whatever the number of events, every set as one JSON parameter, in
// this order — tasks; assignees, labels, relations and field values;
// comments; pending deliveries and claims; agents' wake-ups; the history
// (one `recordTaskEvents`, with its listeners and webhooks); `undone_by`; and
// the live events. All inside the caller's transaction.

const TASK_SQL = getTableColumns(tasks);

/** A column of `tasks` as `jsonRows` carries it: its SQL name and type. */
const taskColumn = (key: (typeof TASK_COLUMNS)[number]): JsonRowsColumn => ({
	name: TASK_SQL[key].name,
	type:
		key === "estimate" ||
		key === "completedAt" ||
		key === "deletedAt" ||
		key === "updatedAt"
			? "int"
			: "text",
});

/**
 * `tasks`: per task only the columns that changed, each with a flag (`s_<c>`)
 * saying it is set, so a long description travels only when it changed and
 * the SQL is the same for any task and any number of them.
 */
async function writeTasks(
	tx: Tx,
	rows: UndoDecision["writes"]["tasks"],
): Promise<void> {
	if (rows.length === 0) return;
	const cols = TASK_COLUMNS.map((key) => ({ key, ...taskColumn(key) }));
	const j = jsonRows(
		tx,
		"j",
		[
			{ name: "id", type: "text" },
			...cols.flatMap((c): JsonRowsColumn[] => [
				{ name: c.name, type: c.type },
				{ name: `s_${c.name}`, type: "int" },
			]),
		],
		rows.map(({ id, set }) => {
			const row: Record<string, string | number | null> = { id };
			for (const c of cols)
				if (c.key in set) {
					row[c.name] =
						(set as Record<string, string | number | null>)[c.key] ?? null;
					row[`s_${c.name}`] = 1;
				}
			return row;
		}),
	);
	const set: Record<string, SQL> = {};
	for (const c of cols)
		set[c.key] =
			sql`CASE WHEN ${sql.raw(`j.s_${c.name}`)} = 1 THEN ${sql.raw(`j.${c.name}`)} ELSE ${TASK_SQL[c.key]} END`;
	await tx.update(tasks).set(set).from(j).where(sql`${tasks.id} = j.id`);
}

const pairCols = (a: string, b: string): JsonRowsColumn[] => [
	{ name: a, type: "text" },
	{ name: b, type: "text" },
];

async function writeAssignees(
	tx: Tx,
	w: UndoDecision["writes"]["assignees"],
): Promise<void> {
	if (w.remove.length > 0) {
		const p = jsonRows(
			tx,
			"p",
			pairCols("task_id", "user_id"),
			w.remove.map((r) => ({ task_id: r.taskId, user_id: r.userId })),
		);
		await tx
			.delete(taskAssignees)
			.where(
				sql`(${taskAssignees.taskId}, ${taskAssignees.userId}) IN (SELECT p.task_id, p.user_id FROM ${p})`,
			);
	}
	if (w.add.length > 0) {
		const p = jsonRows(
			tx,
			"p",
			[...pairCols("task_id", "user_id"), { name: "created_at", type: "int" }],
			w.add.map((r) => ({
				task_id: r.taskId,
				user_id: r.userId,
				created_at: r.createdAt,
			})),
		);
		// Columns in the table's order (drizzle names them all).
		await tx
			.insert(taskAssignees)
			.select(sql`SELECT p.task_id, p.user_id, p.created_at FROM ${p}`);
	}
}

async function writeLabels(
	tx: Tx,
	w: UndoDecision["writes"]["labels"],
): Promise<void> {
	const rows = (list: { taskId: string; labelId: string }[]) =>
		jsonRows(
			tx,
			"p",
			pairCols("task_id", "label_id"),
			list.map((r) => ({ task_id: r.taskId, label_id: r.labelId })),
		);
	if (w.remove.length > 0)
		await tx
			.delete(taskLabels)
			.where(
				sql`(${taskLabels.taskId}, ${taskLabels.labelId}) IN (SELECT p.task_id, p.label_id FROM ${rows(w.remove)})`,
			);
	// Columns in the table's order (drizzle names them all).
	if (w.add.length > 0)
		await tx
			.insert(taskLabels)
			.select(sql`SELECT p.task_id, p.label_id FROM ${rows(w.add)}`);
}

async function writeRelations(
	ctx: Ctx,
	tx: Tx,
	w: UndoDecision["writes"]["relations"],
): Promise<void> {
	if (w.remove.length > 0)
		await tx
			.delete(taskRelations)
			.where(inJsonList(tx, taskRelations.id, w.remove));
	if (w.add.length > 0) {
		const p = jsonRows(
			tx,
			"p",
			[
				{ name: "id", type: "text" },
				{ name: "from_task_id", type: "text" },
				{ name: "to_task_id", type: "text" },
				{ name: "type", type: "text" },
				{ name: "created_by", type: "text" },
				{ name: "created_at", type: "int" },
			],
			w.add.map((r) => ({
				id: ctx.newId(),
				from_task_id: r.fromTaskId,
				to_task_id: r.toTaskId,
				type: r.type,
				created_by: r.createdBy,
				created_at: r.createdAt,
			})),
		);
		// Columns in the table's order (drizzle names them all).
		await tx
			.insert(taskRelations)
			.select(
				sql`SELECT p.id, p.from_task_id, p.to_task_id, p.type, p.created_by, p.created_at FROM ${p}`,
			);
	}
}

/** Pending wake-ups of agents for an assignment (or a task) the undo took away. */
async function dropDeliveries(
	tx: Tx,
	w: UndoDecision["writes"]["deliveries"],
): Promise<void> {
	if (w.pairs.length === 0 && w.tasks.length === 0) return;
	const p = jsonRows(
		tx,
		"p",
		pairCols("task_id", "user_id"),
		w.pairs.map((r) => ({ task_id: r.taskId, user_id: r.userId })),
	);
	await tx
		.delete(webhookDeliveries)
		.where(
			and(
				eq(webhookDeliveries.state, "pending"),
				or(
					sql`(${webhookDeliveries.taskId}, ${webhookDeliveries.userId}) IN (SELECT p.task_id, p.user_id FROM ${p})`,
					inJsonList(tx, webhookDeliveries.taskId, w.tasks),
				),
			),
		);
}

/**
 * Writes `d` in the caller's transaction (see the order above). `ctx` is the
 * undo's: its one `now` is every instant written. Throws `conflict` (and so
 * rolls everything back) when an event to mark was undone meanwhile.
 */
export async function applyUndo(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	d: UndoDecision,
): Promise<void> {
	const { writes } = d;
	await writeTasks(tx, writes.tasks);
	await writeAssignees(tx, writes.assignees);
	await writeLabels(tx, writes.labels);
	await writeRelations(ctx, tx, writes.relations);
	await writeFieldValuesSet(ctx, tx, writes.fieldValues);
	if (writes.comments.length > 0)
		await tx
			.delete(comments)
			.where(inJsonList(tx, comments.id, writes.comments));
	await dropDeliveries(tx, writes.deliveries);
	await releaseClaims(tx, writes.claims);
	// One answer per agent for the whole undo (an undo changes no agent).
	const known = new Map<string, boolean>();
	for (const w of writes.wakeups)
		await queueAgentWakeups(
			ctx,
			tx,
			actor,
			w.task,
			w.project,
			w.userIds,
			known,
		);
	if (d.entries.length > 0)
		await recordTaskEvents(ctx, tx, actor, d.entries, { at: ctx.now() });
	if (d.marks.length > 0) {
		const m = jsonRows(
			tx,
			"m",
			pairCols("event_id", "undone_by"),
			d.marks.map((r) => ({ event_id: r.eventId, undone_by: r.undoneBy })),
		);
		const marked = await tx
			.update(taskEvents)
			.set({ undoneBy: sql`m.undone_by` })
			.from(m)
			.where(
				and(sql`${taskEvents.id} = m.event_id`, isNull(taskEvents.undoneBy)),
			)
			.returning({ id: taskEvents.id });
		// Writers are serialized, so this cannot happen; if it did, roll everything back.
		if (marked.length !== d.marks.length)
			throw new PulsoError("conflict", {
				es: "Ese cambio ya se deshizo; inténtalo de nuevo",
				en: "That change was already undone; try again",
			});
	}
	for (const n of d.live.notes)
		announce(
			tx,
			n.op === "comments"
				? commentsEvent(n.task, n.project, actor, ctx)
				: taskEvent(n.op, n.task, n.project, actor, ctx),
		);
}
