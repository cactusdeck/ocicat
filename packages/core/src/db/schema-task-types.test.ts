import { describe, expect, it } from "vitest";
import {
	expectDefined,
	seedProject,
	seedTask,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, openTestDb } from "../testing/harness";
import { replayTables } from "../testing/replay";
import { migrate } from "./migrate";
import { migrations } from "./migrations.generated";
import { tasks } from "./schema";

const TAG = "task_types";

describe("the task types migration", () => {
	it("gives the tasks of an older database type 'task' and no epic", async () => {
		const index = migrations.findIndex((m) => m.tag.endsWith(`_${TAG}`));
		expect(index).toBeGreaterThan(0);
		const db = await openTestDb();
		await migrate(db, { migrations: migrations.slice(0, index) });
		const src = await createTestCtx();
		const ws = await seedWorkspace(src);
		const { project, statuses: sts } = await seedProject(src, {
			workspaceId: ws.id,
		});
		const task = await seedTask(src, {
			projectId: project.id,
			statusId: expectDefined(sts[0]).id,
		});
		await replayTables(src.db, db, [
			"workspaces",
			"projects",
			"project_keys",
			"statuses",
			"tasks",
		]);
		const { applied } = await migrate(db);
		expect(applied[0]).toMatch(new RegExp(`_${TAG}$`));
		const rows = await db.select().from(tasks);
		expect(rows).toEqual([
			{ ...task, type: "task", epicId: null, cycleId: null, milestoneId: null },
		]);
	});
});
