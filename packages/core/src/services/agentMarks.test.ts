import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { seedTask } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { listActivity } from "./activity";
import { getTaskById, listTasks } from "./taskReads";
import { updateTask } from "./tasks";
import { undoEvent } from "./undo";

const mcp = (userId: string, workspaceId: string): Actor => ({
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
	const task = await seedTask(w.ctx, {
		projectId: w.project.id,
		statusId: w.status("Por hacer").id,
		title: "Original",
	});
	return { ...w, task };
}

describe("editedByAgent on task summaries", () => {
	it("is set when the latest change came through MCP, in lists and in the detail", async () => {
		const w = await world();
		await updateTask(w.ctx, mcp(w.ana.id, w.ws.id), w.task.id, {
			title: "Por agente",
		});
		const page = await listTasks(w.ctx, as(w.ana.id), {
			projectId: w.project.id,
			limit: 50,
		});
		expect(page.items[0]?.editedByAgent).toBe(true);
		const detail = await getTaskById(w.ctx, as(w.ana.id), w.task.id);
		expect(detail.editedByAgent).toBe(true);
	});

	it("is left out when a person changed it last, or nobody did", async () => {
		const w = await world();
		const before = await getTaskById(w.ctx, as(w.ana.id), w.task.id);
		expect("editedByAgent" in before).toBe(false);
		await updateTask(w.ctx, mcp(w.ana.id, w.ws.id), w.task.id, {
			title: "Por agente",
		});
		w.ctx.advance(1000);
		await updateTask(w.ctx, as(w.ana.id), w.task.id, { title: "Por Ana" });
		const after = await getTaskById(w.ctx, as(w.ana.id), w.task.id);
		expect("editedByAgent" in after).toBe(false);
	});
});

describe("undoneAt on history events", () => {
	it("is the instant of the undo, and null before", async () => {
		const w = await world();
		const agent = mcp(w.ana.id, w.ws.id);
		await updateTask(w.ctx, agent, w.task.id, { title: "Por agente" });
		const read = async () =>
			(await listActivity(w.ctx, as(w.ana.id), w.task.id, { limit: 50 })).items
				.flatMap((i) => (i.type === "event" ? [i.event] : []))
				.find((e) => e.kind === "title" && !("undoOf" in e.data));
		const ev = await read();
		expect(ev?.undoneAt ?? null).toBeNull();
		w.ctx.advance(5000);
		const res = await undoEvent(w.ctx, as(w.ana.id), ev?.id ?? "");
		expect(res.undone).toBe(true);
		const done = await read();
		expect(typeof done?.undoneAt).toBe("number");
	});
});
