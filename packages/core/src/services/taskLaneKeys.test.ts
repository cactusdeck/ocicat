import { getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { statuses, taskAssignees, tasks } from "../db/schema";
import { createTestCtx } from "../testing/harness";
import { categoryKey, epicKey, ownerKey } from "./taskLaneKeys";

// The lane keys are built from the schema's own objects: whatever name a column or
// table has, the generated SQL carries it. A hand-written name would not follow a rename.
describe("lane key expressions", () => {
	it("are generated from the schema's table and column objects", async () => {
		const { db } = await createTestCtx();
		const sqlOf = (key: ReturnType<typeof ownerKey>) =>
			db.select({ key }).from(tasks).toSQL().sql;
		const names = (...cols: { name: string }[]) => cols.map((c) => c.name);
		const has = (text: string, parts: string[]) => {
			for (const p of parts) expect(text, p).toContain(`"${p}"`);
		};
		has(sqlOf(ownerKey(db)), [
			getTableName(taskAssignees),
			...names(
				tasks.primaryAssigneeId,
				taskAssignees.userId,
				taskAssignees.taskId,
				taskAssignees.createdAt,
			),
		]);
		has(sqlOf(epicKey(db)), [
			getTableName(tasks),
			...names(
				tasks.epicId,
				tasks.parentId,
				tasks.type,
				tasks.deletedAt,
				tasks.id,
			),
		]);
		has(sqlOf(categoryKey(db)), [
			getTableName(statuses),
			...names(statuses.category, statuses.id, tasks.statusId),
		]);
	});
});
