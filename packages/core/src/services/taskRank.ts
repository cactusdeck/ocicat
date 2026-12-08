import { generateKeyBetween, PulsoError } from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, gt, isNull, lt, ne } from "drizzle-orm";
import { tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";

/** Ranks are unique per project (soft-deleted tasks keep theirs), ordered per column. */

/** A rank after every task of the project. */
export async function rankAtEnd(
	db: DbOrTx,
	projectId: string,
): Promise<string> {
	const [last] = await db
		.select({ rank: tasks.rank })
		.from(tasks)
		.where(eq(tasks.projectId, projectId))
		.orderBy(desc(tasks.rank))
		.limit(1);
	return generateKeyBetween(last?.rank ?? null, null);
}

/**
 * A rank that puts the moving task right after `afterTaskId` in column
 * `statusId`, or on top of the column when it is `null`. The moving task is
 * left out of every calculation.
 */
export async function rankAfter(
	db: DbOrTx,
	projectId: string,
	statusId: string,
	afterTaskId: string | null,
	movingTaskId: string,
): Promise<string> {
	const others = and(
		eq(tasks.projectId, projectId),
		ne(tasks.id, movingTaskId),
	);
	if (afterTaskId !== null) {
		const [after] = await db
			.select({ rank: tasks.rank })
			.from(tasks)
			.where(
				and(
					others,
					eq(tasks.id, afterTaskId),
					eq(tasks.statusId, statusId),
					isNull(tasks.deletedAt),
				),
			)
			.limit(1);
		if (!after)
			throw new PulsoError(
				"validation",
				{
					es: "La tarea de referencia no está en esa columna de este proyecto",
					en: "The reference task is not in that column of this project",
				},
				{ field: "afterTaskId" },
			);
		const [next] = await db
			.select({ rank: tasks.rank })
			.from(tasks)
			.where(and(others, gt(tasks.rank, after.rank)))
			.orderBy(asc(tasks.rank))
			.limit(1);
		return generateKeyBetween(after.rank, next?.rank ?? null);
	}
	const [first] = await db
		.select({ rank: tasks.rank })
		.from(tasks)
		.where(and(others, eq(tasks.statusId, statusId), isNull(tasks.deletedAt)))
		.orderBy(asc(tasks.rank))
		.limit(1);
	if (!first) return rankAtEnd(db, projectId);
	const [before] = await db
		.select({ rank: tasks.rank })
		.from(tasks)
		.where(and(others, lt(tasks.rank, first.rank)))
		.orderBy(desc(tasks.rank))
		.limit(1);
	return generateKeyBetween(before?.rank ?? null, first.rank);
}
