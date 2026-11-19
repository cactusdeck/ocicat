import {
	type AnyColumn,
	and,
	asc,
	eq,
	exists,
	isNotNull,
	isNull,
	ne,
	type SQL,
	sql,
} from "drizzle-orm";
import { aliasOf } from "../db/dialect";
import { statuses, taskAssignees, tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";

// The per-task values a board groups by, as typed Drizzle expressions: a renamed
// column or table breaks the build instead of a query at runtime.

/**
 * The person lane of a task: its primary assignee or, without one, the person
 * assigned first (assignment order, then id). Null = nobody. One value per
 * task, unlike the list's "assignee" group.
 */
export function ownerKey(db: DbOrTx): SQL<string | null> {
	const a = aliasOf(db, taskAssignees, "owner_assignment");
	const first = db
		.select({ userId: a.userId })
		.from(a)
		.where(eq(a.taskId, tasks.id))
		.orderBy(asc(a.createdAt), asc(a.userId))
		.limit(1);
	return sql<string | null>`coalesce(${tasks.primaryAssigneeId}, (${first}))`;
}

/** A live epic with this id (the epic itself is not in the trash). */
const liveEpic = (db: DbOrTx, id: AnyColumn) => {
	const e = aliasOf(db, tasks, "live_epic");
	return exists(
		db
			.select({ one: sql`1` })
			.from(e)
			.where(and(eq(e.id, id), eq(e.type, "epic"), isNull(e.deletedAt))),
	);
};

/**
 * The epic a task shows (same rule as the epic filter): its own live epic, else the
 * live epic of its live parent (never for an epic). Null = no epic.
 */
export function epicKey(db: DbOrTx): SQL<string | null> {
	const p = aliasOf(db, tasks, "epic_parent");
	const parentEpic = db
		.select({ epicId: p.epicId })
		.from(p)
		.where(
			and(
				eq(p.id, tasks.parentId),
				isNull(p.deletedAt),
				isNotNull(p.epicId),
				liveEpic(db, p.epicId),
			),
		);
	return sql<
		string | null
	>`case when ${and(isNotNull(tasks.epicId), liveEpic(db, tasks.epicId))} then ${tasks.epicId} when ${and(ne(tasks.type, "epic"), isNotNull(tasks.parentId))} then (${parentEpic}) else null end`;
}

/** The category of the task's status. */
export function categoryKey(db: DbOrTx): SQL<string | null> {
	const own = db
		.select({ category: statuses.category })
		.from(statuses)
		.where(eq(statuses.id, tasks.statusId));
	return sql<string | null>`(${own})`;
}
