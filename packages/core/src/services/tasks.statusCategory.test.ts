import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { statuses, tasks } from "../db/schema";
import { seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { updateStatus } from "./statuses";
import { moveTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const mk = (title: string, statusName: string) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status(statusName).id,
			title,
		});
	return { ...s, mk, actor: as(s.ana.id) };
}

describe("moveTask by statusCategory", () => {
	it("goes to the first status of that category by position, whatever the row order", async () => {
		const s = await setup();
		const task = await s.mk("t", "Por hacer");
		// Two more "started" statuses; the one with the smallest position wins even
		// though it is stored last.
		const first = s.status("En curso");
		const [lo] = await s.ctx.db
			.insert(statuses)
			.values({
				id: "zzz-late-row",
				projectId: s.project.id,
				name: "Before",
				category: "started",
				color: "blue",
				position: "A0",
				createdAt: 1,
			})
			.returning();
		expect(lo).toBeDefined();
		const moved = await moveTask(s.ctx, s.actor, task.id, {
			statusCategory: "started",
		});
		expect(moved.statusId).toBe("zzz-late-row");
		expect(moved.statusId).not.toBe(first.id);
		const [row] = await s.ctx.db
			.select()
			.from(statuses)
			.where(eq(statuses.id, "zzz-late-row"));
		expect(row?.category).toBe("started");
	});

	it("keeps the task's own status when it already is in that category", async () => {
		const s = await setup();
		const task = await s.mk("t", "En curso");
		const moved = await moveTask(s.ctx, s.actor, task.id, {
			statusCategory: "started",
		});
		expect(moved.statusId).toBe(s.status("En curso").id);
	});

	it("is exclusive with statusId and with keepStatus; an empty category is validation", async () => {
		const s = await setup();
		const task = await s.mk("t", "Por hacer");
		const code = async (input: object) =>
			(await rejection(moveTask(s.ctx, s.actor, task.id, input as never)))
				?.code;
		expect(
			await code({ statusCategory: "started", statusId: s.status("Hecho").id }),
		).toBe("validation");
		expect(await code({ statusCategory: "nope" })).toBe("validation");
		// Cancelled category without any status in this project.
		await s.ctx.db
			.delete(statuses)
			.where(eq(statuses.id, s.status("Cancelado").id));
		expect(await code({ statusCategory: "canceled" })).toBe("validation");
	});

	it("moves a task with a position and completes it when the category is done", async () => {
		const s = await setup();
		const a = await s.mk("a", "Hecho");
		const t = await s.mk("t", "Por hacer");
		const moved = await moveTask(s.ctx, s.actor, t.id, {
			statusCategory: "done",
			afterTaskId: a.id,
		});
		expect(moved.statusId).toBe(s.status("Hecho").id);
		const [row] = await s.ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.completedAt).not.toBeNull();
	});

	it("warns when the column it lands in is over its WIP limit", async () => {
		const s = await setup();
		const doing = s.status("En curso");
		await updateStatus(s.ctx, s.actor, doing.id, { wipLimit: 1 });
		await s.mk("already", "En curso");
		const t = await s.mk("t", "Por hacer");
		const moved = await moveTask(s.ctx, s.actor, t.id, {
			statusCategory: "started",
		});
		expect(moved.statusId).toBe(doing.id);
		expect(moved.warnings?.length ?? 0).toBeGreaterThan(0);
	});
});
