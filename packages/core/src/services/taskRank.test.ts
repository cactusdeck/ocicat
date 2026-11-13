import { describe, expect, it } from "vitest";
import { seedTask } from "../testing/fixtures";
import { rejection, setupTasks } from "../testing/taskFixtures";
import { rankAfter, rankAtEnd } from "./taskRank";

describe("rankAtEnd / rankAfter", () => {
	it("starts an empty project and always lands after the last rank", async () => {
		const { ctx, project, status } = await setupTasks();
		const first = await rankAtEnd(ctx.db, project.id);
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
			rank: first,
		});
		expect((await rankAtEnd(ctx.db, project.id)) > t.rank).toBe(true);
	});

	it("falls back to the end for an empty column and ignores the moving task", async () => {
		const { ctx, project, status } = await setupTasks();
		const a = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
			rank: "a0",
		});
		const empty = await rankAfter(
			ctx.db,
			project.id,
			status("En curso").id,
			null,
			"nobody",
		);
		expect(empty > a.rank).toBe(true);
		// Moving the only task of its column to the top of that column.
		const same = await rankAfter(
			ctx.db,
			project.id,
			status("Por hacer").id,
			null,
			a.id,
		);
		expect(same > a.rank).toBe(true);
	});

	it("places a rank strictly between a task and the next of ANY column", async () => {
		const { ctx, project, status } = await setupTasks();
		const todo = status("Por hacer").id;
		const a = await seedTask(ctx, {
			projectId: project.id,
			statusId: todo,
			rank: "a0",
		});
		const other = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("En curso").id,
			rank: "a1",
		});
		const moving = await seedTask(ctx, {
			projectId: project.id,
			statusId: todo,
			rank: "a2",
		});
		const r = await rankAfter(ctx.db, project.id, todo, a.id, moving.id);
		expect(r > a.rank && r < other.rank).toBe(true);
	});

	it("rejects a reference in another column, itself, or missing", async () => {
		const { ctx, project, status } = await setupTasks();
		const x = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("En curso").id,
		});
		const m = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
		});
		for (const after of [x.id, m.id, "missing"]) {
			const e = await rejection(
				rankAfter(ctx.db, project.id, status("Por hacer").id, after, m.id),
			);
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("afterTaskId");
		}
	});
});
