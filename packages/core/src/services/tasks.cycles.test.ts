import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cycles, taskEvents, tasks } from "../db/schema";
import { seedCycle, seedProject } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createCycle } from "./cycles";
import { getTaskById, listTasks } from "./taskReads";
import { createTask, createTasks, updateTask, updateTasks } from "./tasks";

const TODAY = "2026-11-16";

async function setup() {
	const s = await setupTasks();
	const actor = as(s.ana.id);
	const c1 = await createCycle(
		s.ctx,
		actor,
		s.project.id,
		{ startDate: "2026-11-16", endDate: "2026-11-29" },
		{ today: TODAY },
	);
	const c2 = await createCycle(
		s.ctx,
		actor,
		s.project.id,
		{},
		{ today: TODAY },
	);
	const mk = (title = "T") =>
		createTask(s.ctx, actor, { projectId: s.project.id, title });
	return { ...s, actor, c1, c2, mk };
}

const history = async (s: Awaited<ReturnType<typeof setup>>, taskId: string) =>
	(
		await s.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, taskId))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
	)
		.filter((e) => e.kind === "cycle")
		.map((e) => JSON.parse(e.data) as unknown);

describe("a task in a cycle", () => {
	it("has no cycle by default and reads cycleId in summary and detail", async () => {
		const s = await setup();
		const t = await s.mk();
		expect(t.cycleId).toBeNull();
		await updateTask(s.ctx, s.actor, t.id, { cycleId: s.c1.id });
		expect((await getTaskById(s.ctx, s.actor, t.id)).cycleId).toBe(s.c1.id);
		const page = await listTasks(s.ctx, s.actor, { projectId: s.project.id });
		expect(page.items[0]?.cycleId).toBe(s.c1.id);
	});

	it("can be created inside a cycle", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Nueva",
			cycleId: s.c1.id,
		});
		expect(t.cycleId).toBe(s.c1.id);
		const many = await createTasks(s.ctx, s.actor, [
			{ projectId: s.project.id, title: "A", cycleId: s.c2.id },
			{ projectId: s.project.id, title: "B" },
		]);
		expect(many.map((m) => m.cycleId)).toEqual([s.c2.id, null]);
	});

	it("records a cycle event {from, to} on every change and none when unchanged", async () => {
		const s = await setup();
		const t = await s.mk();
		await updateTask(s.ctx, s.actor, t.id, { cycleId: s.c1.id });
		await updateTask(s.ctx, s.actor, t.id, { cycleId: s.c1.id });
		await updateTask(s.ctx, s.actor, t.id, { cycleId: s.c2.id });
		await updateTask(s.ctx, s.actor, t.id, { cycleId: null });
		expect(await history(s, t.id)).toEqual([
			{ from: null, to: s.c1.id },
			{ from: s.c1.id, to: s.c2.id },
			{ from: s.c2.id, to: null },
		]);
	});

	it("rejects a cycle of another project, naming cycleId and the valid ones", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const foreign = await seedCycle(s.ctx, {
			projectId: other.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		const t = await s.mk();
		const err = await rejection(
			updateTask(s.ctx, s.actor, t.id, { cycleId: foreign.id }),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("cycleId");
		expect(err?.details?.valid).toEqual([
			{ id: s.c1.id, number: 1, name: null },
			{ id: s.c2.id, number: 2, name: null },
		]);
		const created = await rejection(
			createTask(s.ctx, s.actor, {
				projectId: s.project.id,
				title: "X",
				cycleId: foreign.id,
			}),
		);
		expect(created?.details?.field).toBe("cycleId");
	});

	it("rejects a closed cycle, an unknown id and a deleted cycle", async () => {
		const s = await setup();
		const t = await s.mk();
		await s.ctx.db
			.update(cycles)
			.set({ closedAt: 7 })
			.where(eq(cycles.id, s.c1.id));
		for (const id of [s.c1.id, "nope"]) {
			const err = await rejection(
				updateTask(s.ctx, s.actor, t.id, { cycleId: id }),
			);
			expect(err?.code).toBe("validation");
			expect(err?.details?.field).toBe("cycleId");
		}
		expect(await history(s, t.id)).toEqual([]);
	});

	it("lets a task leave a closed cycle", async () => {
		const s = await setup();
		const t = await s.mk();
		await updateTask(s.ctx, s.actor, t.id, { cycleId: s.c1.id });
		await s.ctx.db
			.update(cycles)
			.set({ closedAt: 7 })
			.where(eq(cycles.id, s.c1.id));
		await updateTask(s.ctx, s.actor, t.id, { cycleId: s.c2.id });
		const [row] = await s.ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.cycleId).toBe(s.c2.id);
	});

	it("moves many tasks at once with the bulk update, in one batch of history", async () => {
		const s = await setup();
		const a = await s.mk("A");
		const b = await s.mk("B");
		const out = await updateTasks(
			s.ctx,
			s.actor,
			[a.ref, b.ref],
			{ cycleId: s.c1.id },
			{ workspace: s.ws.id },
		);
		expect(out.map((o) => o.cycleId)).toEqual([s.c1.id, s.c1.id]);
		expect(await history(s, a.id)).toEqual([{ from: null, to: s.c1.id }]);
		expect(await history(s, b.id)).toEqual([{ from: null, to: s.c1.id }]);
	});

	it("rejects the whole bulk change when one task cannot take the cycle", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const oc = await seedCycle(s.ctx, {
			projectId: other.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		const a = await s.mk("A");
		const err = await rejection(
			updateTasks(
				s.ctx,
				s.actor,
				[a.ref],
				{ cycleId: oc.id },
				{ workspace: s.ws.id },
			),
		);
		expect(err?.details?.field).toBe("cycleId");
		expect(await history(s, a.id)).toEqual([]);
	});

	it("does not give sub-tasks the cycle of their parent", async () => {
		const s = await setup();
		const parent = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Mother",
			cycleId: s.c1.id,
		});
		const sub = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Child",
			parentId: parent.id,
		});
		expect(sub.cycleId).toBeNull();
	});
});
