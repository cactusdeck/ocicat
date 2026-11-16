import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { cycles, taskEvents, tasks } from "../db/schema";
import { seedCycle, seedTask } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { updateTask } from "./tasks";
import { undoEvent } from "./undo";

const agentOf = (userId: string, workspaceId: string): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: "S1",
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "portátil",
	},
});

async function world() {
	const w = await setupTasks();
	const agent = agentOf(w.ana.id, w.ws.id);
	const c1 = await seedCycle(w.ctx, {
		projectId: w.project.id,
		startDate: "2026-11-16",
		endDate: "2026-11-29",
	});
	const c2 = await seedCycle(w.ctx, {
		projectId: w.project.id,
		startDate: "2026-11-30",
		endDate: "2026-12-13",
	});
	const t = await seedTask(w.ctx, {
		projectId: w.project.id,
		statusId: w.status("Por hacer").id,
	});
	const eventOf = async (n = 0) => {
		const rows = (
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, t.id))
				.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
		).filter((e) => e.kind === "cycle" && !e.data.includes("undoOf"));
		const row = rows[n];
		if (!row) throw new Error("no cycle event");
		return row;
	};
	const cycleOf = async () =>
		(await w.ctx.db.select().from(tasks).where(eq(tasks.id, t.id)))[0]?.cycleId;
	return { ...w, agent, c1, c2, t, eventOf, cycleOf };
}

describe("undoEvent: cycle", () => {
	it("puts the task back where it was and writes its own cycle event", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c1.id });
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c2.id });
		const ev = await w.eventOf(1);
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		expect(await w.cycleOf()).toBe(w.c1.id);
		const all = (
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, w.t.id))
		).filter((e) => e.kind === "cycle" && e.data.includes("undoOf"));
		expect(all).toHaveLength(1);
		expect(JSON.parse(all[0]?.data ?? "{}")).toMatchObject({
			from: w.c2.id,
			to: w.c1.id,
		});
	});

	it("takes the task out of the cycle when it came from none", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c1.id });
		const ev = await w.eventOf();
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		expect(await w.cycleOf()).toBeNull();
	});

	it("says changed_since when someone moved the task again", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c1.id });
		const ev = await w.eventOf();
		await updateTask(w.ctx, as(w.bob.id), w.t.id, { cycleId: w.c2.id });
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "changed_since",
		});
		expect(await w.cycleOf()).toBe(w.c2.id);
	});

	it("says not_undoable when the cycle it came from is closed", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c1.id });
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c2.id });
		const ev = await w.eventOf(1);
		await w.ctx.db
			.update(cycles)
			.set({ closedAt: 9 })
			.where(eq(cycles.id, w.c1.id));
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect(await w.cycleOf()).toBe(w.c2.id);
	});

	it("says not_undoable when the cycle it came from was deleted", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c1.id });
		await updateTask(w.ctx, w.agent, w.t.id, { cycleId: w.c2.id });
		const ev = await w.eventOf(1);
		await w.ctx.db.delete(cycles).where(eq(cycles.id, w.c1.id));
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
	});
});
