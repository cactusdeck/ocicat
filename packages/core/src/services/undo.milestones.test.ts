import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { milestones, taskEvents, tasks } from "../db/schema";
import { seedMilestone, seedTask } from "../testing/fixtures";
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
	const m1 = await seedMilestone(w.ctx, { workspaceId: w.ws.id, name: "Beta" });
	const m2 = await seedMilestone(w.ctx, { workspaceId: w.ws.id, name: "GA" });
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
		).filter((e) => e.kind === "milestone" && !e.data.includes("undoOf"));
		const row = rows[n];
		if (!row) throw new Error("no milestone event");
		return row;
	};
	const milestoneOf = async () =>
		(await w.ctx.db.select().from(tasks).where(eq(tasks.id, t.id)))[0]
			?.milestoneId;
	return { ...w, agent, m1, m2, t, eventOf, milestoneOf };
}

describe("undoEvent: milestone", () => {
	it("puts the task back where it was and writes its own milestone event", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { milestoneId: w.m1.id });
		await updateTask(w.ctx, w.agent, w.t.id, { milestoneId: w.m2.id });
		const ev = await w.eventOf(1);
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({ undone: true });
		expect(await w.milestoneOf()).toBe(w.m1.id);
		const own = (
			await w.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, w.t.id))
		).filter((e) => e.kind === "milestone" && e.data.includes("undoOf"));
		expect(own).toHaveLength(1);
		expect(JSON.parse(own[0]?.data ?? "{}")).toMatchObject({
			from: w.m2.id,
			to: w.m1.id,
		});
	});

	it("takes the task out of the milestone when it came from none", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { milestoneId: w.m1.id });
		expect(await undoEvent(w.ctx, w.agent, (await w.eventOf()).id)).toEqual({
			undone: true,
		});
		expect(await w.milestoneOf()).toBeNull();
	});

	it("says changed_since when someone moved the task again", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { milestoneId: w.m1.id });
		const ev = await w.eventOf();
		await updateTask(w.ctx, as(w.bob.id), w.t.id, { milestoneId: w.m2.id });
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "changed_since",
		});
	});

	it("says not_undoable when the milestone it came from is closed or deleted", async () => {
		const w = await world();
		await updateTask(w.ctx, w.agent, w.t.id, { milestoneId: w.m1.id });
		await updateTask(w.ctx, w.agent, w.t.id, { milestoneId: w.m2.id });
		const ev = await w.eventOf(1);
		await w.ctx.db
			.update(milestones)
			.set({ closedAt: 9 })
			.where(eq(milestones.id, w.m1.id));
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		await w.ctx.db.delete(milestones).where(eq(milestones.id, w.m1.id));
		expect(await undoEvent(w.ctx, w.agent, ev.id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect(await w.milestoneOf()).toBe(w.m2.id);
	});
});
