import { describe, expect, it } from "vitest";
import {
	expectDefined,
	seedProject,
	seedTask,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, openTestDb, testDialect } from "../testing/harness";
import { replayTables } from "../testing/replay";
import { migrate } from "./migrate";
import { migrations } from "./migrations.generated";
import { cycles, projects, tasks } from "./schema";

const TAG = "cycles";

// The SQLite migration history (replayTables reads SQLite catalogs); the
// PostgreSQL history starts at its one base migration (migrate.test.ts).
describe.skipIf(testDialect() === "postgres")("the cycles migration", () => {
	it("leaves cycles off and tasks without a cycle in an older database", async () => {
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
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: task.id, cycleId: null });
		const [p] = await db.select().from(projects);
		expect([p?.cyclesEnabled, p?.cycleWeeks]).toEqual([false, 2]);
		expect(await db.select().from(cycles)).toEqual([]);
	});
});
