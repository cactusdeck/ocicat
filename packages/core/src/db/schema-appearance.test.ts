import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	expectDefined,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, openTestDb, testDialect } from "../testing/harness";
import { replayTables } from "../testing/replay";
import { migrate } from "./migrate";
import { migrations } from "./migrations.generated";
import { brandAssets, tasks, users, workspaces } from "./schema";

const TAG = "appearance";

/** Every migration up to plan 05's last one, in order: nothing newer is allowed to hide in the list. */
const UP_TO_PLAN_05 = [
	"0000_init",
	"0001_shiny_vivisector",
	"0002_projects_tasks",
	"0003_views",
	"0004_notifications",
	"0005_tokens_agents",
	"0006_oauth_clients_index",
	"0007_webhook_pause",
	"0008_oauth_refresh_grace",
];

// The SQLite migration history (replayTables reads SQLite catalogs); the
// PostgreSQL history starts at its one base migration (migrate.test.ts).
describe.skipIf(testDialect() === "postgres")(
	"the appearance migration",
	() => {
		it("is the one after plan 05's last migration", () => {
			const tags = migrations.map((m) => m.tag);
			expect(tags.slice(0, UP_TO_PLAN_05.length)).toEqual(UP_TO_PLAN_05);
			expect(tags[UP_TO_PLAN_05.length]).toMatch(new RegExp(`_${TAG}$`));
		});

		it("keeps the data of a plan-05 database and adds the table and the column", async () => {
			const index = migrations.findIndex((m) => m.tag.endsWith(`_${TAG}`));
			expect(index).toBe(UP_TO_PLAN_05.length);
			const db = await openTestDb();
			expect(
				(await migrate(db, { migrations: migrations.slice(0, index) })).applied,
			).toEqual(UP_TO_PLAN_05);
			const src = await createTestCtx();
			const ws = await seedWorkspace(src);
			const user = await seedUser(src);
			const { project, statuses: sts } = await seedProject(src, {
				workspaceId: ws.id,
			});
			const task = await seedTask(src, {
				projectId: project.id,
				statusId: expectDefined(sts[0]).id,
			});
			await replayTables(src.db, db, [
				"users",
				"workspaces",
				"projects",
				"project_keys",
				"statuses",
				"tasks",
			]);
			const { applied } = await migrate(db);
			expect(applied).toHaveLength(migrations.length - index);
			expect(applied[0]).toMatch(new RegExp(`_${TAG}$`));
			expect(await db.select().from(tasks)).toEqual([
				{
					...task,
					type: "task",
					epicId: null,
					cycleId: null,
					milestoneId: null,
				}, // columns added by 0010_task_types, 0013_cycles and 0014_milestones
			]);
			expect((await db.select().from(users)).map((u) => u.id)).toEqual([
				user.id,
			]);
			const [w] = await db.select().from(workspaces);
			expect(w?.appearance).toBeNull();
			expect(await db.select().from(brandAssets)).toEqual([]);
		});
	},
);

describe("brand_assets", () => {
	const row = (over: Partial<typeof brandAssets.$inferInsert> = {}) => ({
		id: crypto.randomUUID(),
		workspaceId: null,
		storageKey: crypto.randomUUID(),
		contentType: "image/png",
		size: 3,
		createdBy: null,
		createdAt: 0,
		...over,
	});

	it("rejects a repeated storage key", async () => {
		const ctx = await createTestCtx();
		const key = crypto.randomUUID();
		await ctx.db.insert(brandAssets).values(row({ storageKey: key }));
		await expect(
			ctx.db.insert(brandAssets).values(row({ storageKey: key })),
		).rejects.toThrow();
	});

	it("goes away with its workspace and keeps the installation's, and outlives its uploader", async () => {
		const ctx = await createTestCtx();
		const a = await seedWorkspace(ctx);
		const b = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const instance = row({ createdBy: user.id });
		await ctx.db
			.insert(brandAssets)
			.values([
				instance,
				row({ workspaceId: a.id }),
				row({ workspaceId: b.id }),
			]);
		await ctx.db.delete(workspaces).where(eq(workspaces.id, a.id));
		expect(
			(await ctx.db.select().from(brandAssets))
				.map((r) => r.workspaceId)
				.sort(),
		).toEqual([null, b.id].sort());
		await ctx.db.delete(users).where(eq(users.id, user.id));
		const [kept] = await ctx.db
			.select()
			.from(brandAssets)
			.where(eq(brandAssets.id, instance.id));
		expect(kept?.createdBy).toBeNull();
	});
});
