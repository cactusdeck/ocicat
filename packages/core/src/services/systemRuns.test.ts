import { and, asc, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { projects, taskEvents, tasks } from "../db/schema";
import { expectDefined, seedCycle, seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listAgentSessions } from "./agentSessions";
import { rollOverCycles } from "./cycleRollover";
import { BAD_RUN_ID, SYSTEM_RUN_ID } from "./events";
import { updateTask, updateTasks } from "./tasks";
import { undoEvent, undoSession } from "./undo";

/** One run of an extension, named in the history as "⚙ R". */
const RUN = "ext:job-1";
const run = (runId: string = RUN): Actor => ({
	kind: "system",
	clientName: "⚙ R",
	runId,
});

/** A person on the web, with a browser session. */
const session = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "sess",
});

const tokenActor = (
	userId: string,
	workspaceId: string,
	agentSessionId?: string,
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	...(agentSessionId ? { agentSessionId } : {}),
	token: {
		id: `tok-${userId}`,
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "portátil",
	},
});

/** Three tasks, and a run that raises their priority in one `updateTasks`. */
async function world() {
	const w = await setupTasks();
	const three = [];
	for (const title of ["Uno", "Dos", "Tres"])
		three.push(
			await seedTask(w.ctx, {
				projectId: w.project.id,
				statusId: w.status("Por hacer").id,
				title,
			}),
		);
	const ids = three.map((t) => t.id);
	const events = () =>
		w.ctx.db
			.select()
			.from(taskEvents)
			.where(inArray(taskEvents.taskId, ids))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id));
	const priorities = async () =>
		(
			await w.ctx.db
				.select({ id: tasks.id, priority: tasks.priority })
				.from(tasks)
				.where(inArray(tasks.id, ids))
		)
			.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
			.map((t) => t.priority);
	return { ...w, ids, events, priorities, admin: session(w.ana.id) };
}

describe("system runs: the run id", () => {
	it("groups what one run wrote under its id, as the history's session", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		const rows = await w.events();
		expect(rows).toHaveLength(3);
		for (const row of rows)
			expect(row).toMatchObject({
				kind: "priority",
				via: "system",
				actorId: null,
				tokenId: null,
				clientName: "⚙ R",
				agentSessionId: RUN,
			});
	});

	it("accepts only `<id>:<rest>`, never the shape of an agent session", () => {
		expect(SYSTEM_RUN_ID.test(RUN)).toBe(true);
		expect(SYSTEM_RUN_ID.test(`ext:${"x".repeat(160)}`)).toBe(true);
		for (const bad of [
			"sin-dos-puntos",
			`ext:${"x".repeat(161)}`,
			"abcd1234.mcp-0001",
			"Ext:job-1",
			"e:job-1",
			"ext:",
			"ext:con espacio",
		])
			expect(SYSTEM_RUN_ID.test(bad), bad).toBe(false);
	});

	it("a run id of another shape makes the write fail, and leaves nothing", async () => {
		const w = await world();
		for (const bad of ["sin-dos-puntos", `ext:${"x".repeat(161)}`]) {
			const error = await rejection(
				updateTasks(w.ctx, run(bad), w.ids, { priority: "high" }),
			);
			// A stable code and reason (not a plain Error, a 500 by HTTP): the extension that
			// rebuilds what its listener threw can tell this programming error apart.
			expect(error?.code).toBe("validation");
			expect(error?.details).toEqual({ field: "runId", reason: BAD_RUN_ID });
		}
		expect(await w.events()).toEqual([]);
		expect(await w.priorities()).toEqual(["none", "none", "none"]);
	});
});

describe("system runs: undo", () => {
	it("a workspace admin with a browser session undoes one change of the run", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		const [first] = await w.events();
		expect(await undoEvent(w.ctx, w.admin, expectDefined(first).id)).toEqual({
			undone: true,
		});
		expect(await w.priorities()).toEqual(["none", "high", "high"]);
	});

	it("a workspace admin with a browser session undoes the whole run", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		expect(await undoSession(w.ctx, w.admin, RUN, w.ws.id)).toEqual({
			undone: 3,
			skipped: [],
		});
		expect(await w.priorities()).toEqual(["none", "none", "none"]);
	});

	it("a task a person changed afterwards is skipped with `changed_since`", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		w.ctx.advance(1_000);
		await updateTask(w.ctx, as(w.bob.id), expectDefined(w.ids[1]), {
			priority: "low",
		});
		const second = (await w.events()).find(
			(e) => e.taskId === w.ids[1] && e.agentSessionId === RUN,
		);
		expect(await undoSession(w.ctx, w.admin, RUN, w.ws.id)).toEqual({
			undone: 2,
			skipped: [{ eventId: expectDefined(second).id, reason: "changed_since" }],
		});
		expect(await w.priorities()).toEqual(["none", "low", "none"]);
	});

	it("a member, an agent's token and an admin's token cannot undo it", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		const [first] = await w.events();
		const id = expectDefined(first).id;
		const member = session(w.bob.id);
		const agent = tokenActor(w.bob.id, w.ws.id, "abcd1234.mcp-0001");
		const adminToken = tokenActor(w.ana.id, w.ws.id);

		expect(
			(await rejection(undoSession(w.ctx, member, RUN, w.ws.id)))?.code,
		).toBe("not_found");
		expect(await undoEvent(w.ctx, member, id)).toEqual({
			undone: false,
			reason: "forbidden",
		});
		expect(
			(await rejection(undoSession(w.ctx, agent, RUN, w.ws.id)))?.code,
		).toBe("not_found");
		expect(await undoEvent(w.ctx, agent, id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect(
			(await rejection(undoSession(w.ctx, adminToken, RUN, w.ws.id)))?.code,
		).toBe("not_found");
		expect(await undoEvent(w.ctx, adminToken, id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
		expect(await w.priorities()).toEqual(["high", "high", "high"]);
	});

	it("in another workspace the run does not exist", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		expect(
			(await rejection(undoSession(w.ctx, w.admin, RUN, "otro-espacio")))?.code,
		).toBe("not_found");
	});
});

describe("system changes without a run id stay as they were", () => {
	it("the roll-over of cycles is not undoable", async () => {
		const w = await world();
		await w.ctx.db
			.update(projects)
			.set({ cyclesEnabled: true, cycleWeeks: 2 })
			.where(eq(projects.id, w.project.id));
		const old = await seedCycle(w.ctx, {
			projectId: w.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await seedCycle(w.ctx, {
			projectId: w.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		await w.ctx.db
			.update(tasks)
			.set({ cycleId: old.id })
			.where(eq(tasks.id, expectDefined(w.ids[0])));
		expect((await rollOverCycles(w.ctx, "2026-11-16")).carried).toBe(1);
		const [carried] = await w.ctx.db
			.select()
			.from(taskEvents)
			.where(
				and(
					eq(taskEvents.taskId, expectDefined(w.ids[0])),
					eq(taskEvents.kind, "cycle"),
				),
			);
		expect(carried).toMatchObject({ via: "system", agentSessionId: null });
		expect(await undoEvent(w.ctx, w.admin, expectDefined(carried).id)).toEqual({
			undone: false,
			reason: "not_undoable",
		});
	});

	it("a move GitHub made is still undoable by a workspace admin", async () => {
		const w = await world();
		const github: Actor = { kind: "system", clientName: "GitHub" };
		await updateTasks(w.ctx, github, [expectDefined(w.ids[0])], {
			statusId: w.status("En curso").id,
		});
		const [moved] = await w.events();
		expect(moved).toMatchObject({ kind: "status", agentSessionId: null });
		expect(await undoEvent(w.ctx, w.admin, expectDefined(moved).id)).toEqual({
			undone: true,
		});
	});
});

describe("system runs: Agents and MCP", () => {
	it("a run is not an agent session: the admin's list leaves it out and keeps the agents'", async () => {
		const w = await world();
		await updateTasks(w.ctx, run(), w.ids, { priority: "high" });
		await updateTask(
			w.ctx,
			tokenActor(w.bob.id, w.ws.id, "abcd1234.mcp-0001"),
			expectDefined(w.ids[0]),
			{ title: "Por un agente" },
		);
		const ids = (await listAgentSessions(w.ctx, w.admin, w.ws.id)).map(
			(s) => s.id,
		);
		expect(ids).toEqual(["abcd1234.mcp-0001"]);
	});

	it("a hundred newer runs do not push an agent's session out of the list", async () => {
		const w = await world();
		const task = expectDefined(w.ids[0]);
		await updateTask(
			w.ctx,
			tokenActor(w.bob.id, w.ws.id, "abcd1234.mcp-0001"),
			task,
			{ title: "Por un agente" },
		);
		for (let i = 0; i < 100; i++) {
			w.ctx.advance(1_000);
			await updateTasks(w.ctx, run(`ext:job-${i}`), [task], {
				priority: i % 2 === 0 ? "high" : "low",
			});
		}
		const ids = (await listAgentSessions(w.ctx, w.admin, w.ws.id)).map(
			(s) => s.id,
		);
		expect(ids).toEqual(["abcd1234.mcp-0001"]);
	});
});
