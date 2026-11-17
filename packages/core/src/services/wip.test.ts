import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { getProject } from "./projects";
import { listStatuses, updateStatus } from "./statuses";
import {
	createTask,
	createTasks,
	deleteTask,
	moveTask,
	updateTask,
	updateTasks,
} from "./tasks";

async function setup() {
	const base = await setupTasks();
	const { ctx, project, status } = base;
	const todo = status("Por hacer");
	const doing = status("En curso");
	const fill = async (statusId: string, n: number) => {
		for (let i = 0; i < n; i++)
			await seedTask(ctx, { projectId: project.id, statusId });
	};
	return { ...base, todo, doing, fill };
}

describe("status WIP limit", () => {
	it("sets, changes and clears the limit; the DTO carries it in lists and details", async () => {
		const { ctx, ana, ws, project, doing } = await setup();
		const set = await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 3 });
		expect(set.wipLimit).toBe(3);
		const list = await listStatuses(ctx, as(ana.id), project.id);
		expect(list.find((s) => s.id === doing.id)?.wipLimit).toBe(3);
		expect(list.find((s) => s.name === "Por hacer")?.wipLimit).toBeNull();
		const detail = await getProject(ctx, as(ana.id), ws.id, project.id);
		expect(detail.statuses.find((s) => s.id === doing.id)?.wipLimit).toBe(3);
		const changed = await updateStatus(ctx, as(ana.id), doing.id, {
			wipLimit: 999,
		});
		expect(changed.wipLimit).toBe(999);
		const cleared = await updateStatus(ctx, as(ana.id), doing.id, {
			wipLimit: null,
		});
		expect(cleared.wipLimit).toBeNull();
	});

	it("rejects 0, 1000, a string and a fraction as validation", async () => {
		const { ctx, ana, doing } = await setup();
		for (const bad of [0, 1000, "3", 1.5, -1]) {
			const e = await rejection(
				updateStatus(ctx, as(ana.id), doing.id, { wipLimit: bad as never }),
			);
			expect(e?.code, String(bad)).toBe("validation");
		}
	});

	it("a token never sets it, even a write token of an admin", async () => {
		const { ctx, ana, ws, doing } = await setup();
		const token: Actor = {
			kind: "user",
			userId: ana.id,
			via: "api",
			token: {
				id: "tok-1",
				workspaceId: ws.id,
				scope: "write",
				projectIds: null,
				clientName: "x",
				name: "x",
			},
		};
		const viaToken = await rejection(
			updateStatus(ctx, token, doing.id, { wipLimit: 2 }),
		);
		expect(viaToken?.code).toBe("forbidden");
	});
});

describe("WIP warnings", () => {
	it("moving into a full column succeeds and warns with the count after the move", async () => {
		const { ctx, ana, project, todo, doing, fill } = await setup();
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 2 });
		await fill(doing.id, 2);
		const t = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		const moved = await moveTask(ctx, as(ana.id), t.id, { statusId: doing.id });
		expect(moved.statusId).toBe(doing.id);
		expect(moved.warnings).toEqual([
			{ code: "wip_exceeded", statusId: doing.id, count: 3, limit: 2 },
		]);
	});

	it("moving into a column that still has room, or with no limit, does not warn", async () => {
		const { ctx, ana, project, todo, doing, fill } = await setup();
		const t = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		expect(
			(await moveTask(ctx, as(ana.id), t.id, { statusId: doing.id })).warnings,
		).toBeUndefined();
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 3 });
		await fill(doing.id, 1);
		const u = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		// column now has 2 (t + 1 filler), u makes 3 = limit: not exceeded
		expect(
			(await moveTask(ctx, as(ana.id), u.id, { statusId: doing.id })).warnings,
		).toBeUndefined();
	});

	it("moving inside the same full column does not warn", async () => {
		const { ctx, ana, project, doing, fill } = await setup();
		await fill(doing.id, 3);
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 1 });
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: doing.id,
		});
		const moved = await moveTask(ctx, as(ana.id), t.id, {
			statusId: doing.id,
			atStart: true,
		});
		expect(moved.warnings).toBeUndefined();
		const kept = await moveTask(ctx, as(ana.id), t.id, {
			atEnd: true,
			keepStatus: true,
		});
		expect(kept.warnings).toBeUndefined();
	});

	it("counts without filters and without deleted tasks", async () => {
		const { ctx, ana, project, todo, doing, fill } = await setup();
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 2 });
		await fill(doing.id, 1);
		const gone = await seedTask(ctx, {
			projectId: project.id,
			statusId: doing.id,
		});
		await deleteTask(ctx, as(ana.id), gone.id);
		const t = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		// 1 live + deleted one ignored; moving makes 2 = limit
		expect(
			(await moveTask(ctx, as(ana.id), t.id, { statusId: doing.id })).warnings,
		).toBeUndefined();
		const u = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		const over = await moveTask(ctx, as(ana.id), u.id, { statusId: doing.id });
		expect(over.warnings?.[0]).toMatchObject({ count: 3, limit: 2 });
	});

	it("creating straight into a full column warns; createTasks warns per item", async () => {
		const { ctx, ana, project, doing, fill } = await setup();
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 1 });
		await fill(doing.id, 1);
		const made = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Nueva",
			statusId: doing.id,
		});
		expect(made.warnings).toEqual([
			{ code: "wip_exceeded", statusId: doing.id, count: 2, limit: 1 },
		]);
		const many = await createTasks(ctx, as(ana.id), [
			{ projectId: project.id, title: "A", statusId: doing.id },
			{ projectId: project.id, title: "B" },
		]);
		expect(many[0]?.warnings?.[0]).toMatchObject({
			statusId: doing.id,
			count: 3,
			limit: 1,
		});
		expect(many[1]?.warnings).toBeUndefined();
	});

	it("updateTask changing the status warns; other edits do not", async () => {
		const { ctx, ana, project, todo, doing, fill } = await setup();
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 1 });
		await fill(doing.id, 1);
		const t = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		const edited = await updateTask(ctx, as(ana.id), t.id, { title: "x" });
		expect(edited.warnings).toBeUndefined();
		const moved = await updateTask(ctx, as(ana.id), t.id, {
			statusId: doing.id,
		});
		expect(moved.warnings?.[0]).toMatchObject({ count: 2, limit: 1 });
	});

	it("updateTasks gives one warning per filled column", async () => {
		const { ctx, ana, project, todo, doing, fill } = await setup();
		await updateStatus(ctx, as(ana.id), doing.id, { wipLimit: 1 });
		await fill(doing.id, 1);
		const a = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		const b = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		const out = await updateTasks(ctx, as(ana.id), [a.id, b.id], {
			statusId: doing.id,
		});
		const all = out.flatMap((t) => t.warnings ?? []);
		expect(all.length).toBeGreaterThan(0);
		expect(new Set(all.map((w) => w.statusId))).toEqual(new Set([doing.id]));
		expect(all.every((w) => w.count === 3 && w.limit === 1)).toBe(true);
	});

	it("a limit also applies to done and canceled columns", async () => {
		const { ctx, ana, project, todo, status } = await setup();
		const done = status("Hecho");
		await updateStatus(ctx, as(ana.id), done.id, { wipLimit: 1 });
		const a = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		const b = await seedTask(ctx, { projectId: project.id, statusId: todo.id });
		await moveTask(ctx, as(ana.id), a.id, { statusId: done.id });
		const over = await moveTask(ctx, as(ana.id), b.id, { statusId: done.id });
		expect(over.warnings?.[0]).toMatchObject({ count: 2, limit: 1 });
	});
});
