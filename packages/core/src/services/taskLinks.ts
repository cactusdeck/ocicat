import type { TaskLinkDTO } from "@cactusdeck/pulso-shared";
import { asc, eq } from "drizzle-orm";
import { taskLinks } from "../db/schema";
import type { DbOrTx } from "../db/types";

/**
 * Pull requests and commits linked to tasks (from GitHub, `githubEvents.ts`).
 * Reading them needs no more than reading the task.
 */

export type TaskLinkRow = typeof taskLinks.$inferSelect;

/** A commit is shown by its short sha, as GitHub does. */
const SHORT_SHA = 7;

export function toTaskLinkDTO(row: TaskLinkRow): TaskLinkDTO {
	return {
		id: row.id,
		provider: row.provider,
		kind: row.kind,
		repo: row.repo,
		number: row.number,
		sha: row.sha === null ? null : row.sha.slice(0, SHORT_SHA),
		title: row.title,
		state: row.state,
		author: row.author,
		url: row.url,
		updatedAt: row.updatedAt,
	};
}

/** The links of a task the caller may read, oldest first. */
export async function loadTaskLinks(
	db: DbOrTx,
	taskId: string,
): Promise<TaskLinkDTO[]> {
	const rows = await db
		.select()
		.from(taskLinks)
		.where(eq(taskLinks.taskId, taskId))
		.orderBy(asc(taskLinks.createdAt), asc(taskLinks.id));
	return rows.map(toTaskLinkDTO);
}
