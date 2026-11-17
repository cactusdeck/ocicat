import type { TaskWarning } from "@cactusdeck/pulso-shared";
import { and, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { statuses, tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";

/**
 * The columns among `statusIds` that hold more live tasks than their WIP limit,
 * counted after the write and without any filter. A write past the limit is
 * allowed; this is how it gets told. Statuses without a limit never appear.
 */
export async function wipWarnings(
	db: DbOrTx,
	projectId: string,
	statusIds: Iterable<string>,
): Promise<TaskWarning[]> {
	const ids = [...new Set(statusIds)];
	if (ids.length === 0) return [];
	const limited = await db
		.select({ id: statuses.id, limit: statuses.wipLimit })
		.from(statuses)
		.where(
			and(
				eq(statuses.projectId, projectId),
				inArray(statuses.id, ids),
				isNotNull(statuses.wipLimit),
			),
		);
	if (limited.length === 0) return [];
	const counts = await db
		.select({ statusId: tasks.statusId, n: count() })
		.from(tasks)
		.where(
			and(
				eq(tasks.projectId, projectId),
				inArray(
					tasks.statusId,
					limited.map((s) => s.id),
				),
				isNull(tasks.deletedAt),
			),
		)
		.groupBy(tasks.statusId);
	const byStatus = new Map(counts.map((c) => [c.statusId, c.n]));
	const out: TaskWarning[] = [];
	for (const s of limited) {
		const n = byStatus.get(s.id) ?? 0;
		if (s.limit !== null && n > s.limit)
			out.push({
				code: "wip_exceeded",
				statusId: s.id,
				count: n,
				limit: s.limit,
			});
	}
	return out;
}

/** `dto` with `warnings` only when there are some, so untouched answers keep their shape. */
export function withWarnings<T extends object>(
	dto: T,
	warnings: TaskWarning[],
): T & { warnings?: TaskWarning[] } {
	return warnings.length > 0 ? { ...dto, warnings } : dto;
}
