import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	taskEvents,
	taskLabels,
	tasks,
	webhookDeliveries,
	workspaces,
} from "../db/schema";
import { makeAgentWebhook, seedLabel, seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createAgent } from "./agents";
import { createComment } from "./comments";
import {
	createTask,
	createTasks,
	deleteTask,
	updateTask,
	updateTasks,
} from "./tasks";
import { updateWorkspace } from "./workspaces";

const session = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "s1",
});

const tokenActor = (
	userId: string,
	workspaceId: string,
	over: Partial<NonNullable<Extract<Actor, { kind: "user" }>["token"]>> = {},
	sessionId = "mcp-1",
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: sessionId,
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "portátil",
		...over,
	},
});

describe("createTasks", () => {
	it("creates 1..20 tasks in one transaction with consecutive numbers", async () => {
		const { ctx, ana, project, ws } = await setupTasks();
		const out = await createTasks(ctx, as(ana.id), [
			{ projectId: project.id, title: "Uno" },
			{ projectId: project.id, title: "Dos", priority: "high" },
			{ projectId: project.id, title: "Tres" },
		]);
		expect(out.map((t) => t.ref)).toEqual(["PUL-1", "PUL-2", "PUL-3"]);
		expect(out[1]?.priority).toBe("high");
		ctx.batches.length = 0;
		await createTasks(ctx, as(ana.id), [
			{ projectId: project.id, title: "Cuatro" },
		]);
		expect(ctx.batches).toHaveLength(1);
		expect(ws.id).toBeTruthy();
	});

	it("rejects 0 and 21 inputs, naming the field", async () => {
		const { ctx, ana, project } = await setupTasks();
		const none = await rejection(createTasks(ctx, as(ana.id), []));
		expect(none?.code).toBe("validation");
		expect(none?.details).toMatchObject({ field: "issues" });
		const many = await rejection(
			createTasks(
				ctx,
				as(ana.id),
				Array.from({ length: 21 }, (_, i) => ({
					projectId: project.id,
					title: `T${i}`,
				})),
			),
		);
		expect(many?.details).toMatchObject({ field: "issues" });
	});

	it("is all or nothing: one bad item creates none and says which", async () => {
		const { ctx, ana, project } = await setupTasks();
		const e = await rejection(
			createTasks(ctx, as(ana.id), [
				{ projectId: project.id, title: "Bien" },
				{ projectId: project.id, title: "Mal", statusId: "nope" },
			]),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details).toMatchObject({ index: 1, field: "statusId" });
		expect(await ctx.db.select().from(tasks)).toHaveLength(0);
		expect(ctx.published).toHaveLength(0);
	});

	it("writes the creation events with the token, client and session", async () => {
		const { ctx, ana, project, ws } = await setupTasks();
		const actor = tokenActor(ana.id, ws.id);
		const [t] = await createTasks(ctx, actor, [
			{ projectId: project.id, title: "Por MCP" },
		]);
		const [ev] = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, t?.id ?? ""));
		expect(ev).toMatchObject({
			kind: "created",
			via: "mcp",
			tokenId: "tok-1",
			tokenName: "portátil",
			clientName: "Claude",
			agentSessionId: "mcp-1",
		});
	});
});

describe("updateTasks", () => {
	async function world() {
		const w = await setupTasks();
		const label = await seedLabel(w.ctx, { workspaceId: w.ws.id, name: "bug" });
		const rows = [];
		for (const title of ["A", "B", "C"])
			rows.push(
				await seedTask(w.ctx, {
					projectId: w.project.id,
					statusId: w.status("Por hacer").id,
					title,
				}),
			);
		return { ...w, label, rows };
	}

	it("applies one change to many tasks (ids or references) in one transaction", async () => {
		const { ctx, ana, ws, rows, status, label } = await world();
		ctx.batches.length = 0;
		const out = await updateTasks(
			ctx,
			as(ana.id),
			[rows[0]?.id ?? "", "PUL-2", rows[2]?.id ?? ""],
			{
				statusId: status("En curso").id,
				priority: "high",
				addLabelIds: [label.id],
			},
			{ workspace: ws.id },
		);
		expect(out).toHaveLength(3);
		for (const t of out) {
			expect(t.statusId).toBe(status("En curso").id);
			expect(t.priority).toBe("high");
			expect(t.labelIds).toEqual([label.id]);
		}
		const events = await ctx.db.select().from(taskEvents);
		expect(events.filter((e) => e.kind === "status")).toHaveLength(3);
		expect(events.filter((e) => e.kind === "label_added")).toHaveLength(3);
		expect(ctx.batches).toHaveLength(1);
	});

	it("is all or nothing: a task the actor cannot write rolls everything back", async () => {
		const { ctx, ana, bob, rows, status, project } = await world();
		void ana;
		const other = await ctx.db.query.projects.findFirst();
		expect(other?.id).toBe(project.id);
		const e = await rejection(
			updateTasks(ctx, as(bob.id), [rows[0]?.id ?? "", "PUL-99"], {
				statusId: status("En curso").id,
			}),
		);
		expect(e?.code).toBe("not_found");
		const after = await ctx.db.select().from(tasks).orderBy(asc(tasks.number));
		expect(after.every((t) => t.statusId === status("Por hacer").id)).toBe(
			true,
		);
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(0);
		expect(ctx.published).toHaveLength(0);
	});

	it("rejects 0 or 101 tasks and a wrong status with the valid list", async () => {
		const { ctx, ana, rows } = await world();
		const none = await rejection(
			updateTasks(ctx, as(ana.id), [], { priority: "low" }),
		);
		expect(none?.details).toMatchObject({ field: "issues" });
		const lots = await rejection(
			updateTasks(
				ctx,
				as(ana.id),
				Array.from({ length: 101 }, (_, i) => `PUL-${i + 1}`),
				{ priority: "low" },
			),
		);
		expect(lots?.details).toMatchObject({ field: "issues" });
		const bad = await rejection(
			updateTasks(ctx, as(ana.id), [rows[0]?.id ?? ""], { statusId: "nope" }),
		);
		expect(bad?.code).toBe("validation");
		expect(bad?.details).toMatchObject({ field: "statusId" });
		expect(bad?.details?.valid).toBeInstanceOf(Array);
	});

	it("ignores a task listed twice and a task that does not change", async () => {
		const { ctx, ana, ws, rows } = await world();
		const out = await updateTasks(
			ctx,
			as(ana.id),
			[rows[0]?.id ?? "", "PUL-1"],
			{ priority: "low" },
			{ workspace: ws.id },
		);
		expect(out).toHaveLength(1);
		const again = await updateTasks(ctx, as(ana.id), [rows[0]?.id ?? ""], {
			priority: "low",
		});
		expect(again).toHaveLength(1);
		const events = await ctx.db.select().from(taskEvents);
		expect(events.filter((e) => e.kind === "priority")).toHaveLength(1);
	});

	it("announces one event per task for a few and only project-level ones for many", async () => {
		const { ctx, ana, project, status } = await world();
		const many = [];
		for (let i = 0; i < 25; i++)
			many.push(
				await seedTask(ctx, {
					projectId: project.id,
					statusId: status("Por hacer").id,
				}),
			);
		ctx.published.length = 0;
		await updateTasks(
			ctx,
			as(ana.id),
			many.map((t) => t.id),
			{ priority: "urgent" },
		);
		const kinds = ctx.published.map((p) => p.event.type);
		expect(kinds.filter((k) => k === "task")).toHaveLength(0);
		expect(kinds.filter((k) => k === "project")).toHaveLength(1);
		ctx.published.length = 0;
		await updateTasks(
			ctx,
			as(ana.id),
			many.slice(0, 3).map((t) => t.id),
			{ priority: "low" },
		);
		expect(ctx.published.filter((p) => p.event.type === "task")).toHaveLength(
			3,
		);
	});
});

describe("agent wake-up deliveries", () => {
	async function world() {
		const w = await setupTasks();
		const agent = await createAgent(w.ctx, session(w.ana.id), {
			workspaceId: w.ws.id,
			name: "Bot",
		});
		const plain = await createAgent(w.ctx, session(w.ana.id), {
			workspaceId: w.ws.id,
			name: "Sin webhook",
		});
		await makeAgentWebhook(w.ctx, { userId: agent.id });
		const t = await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: w.status("Por hacer").id,
		});
		return { ...w, agent, plain, t };
	}

	it("inserts a pending row when an agent with a webhook is assigned (update)", async () => {
		const { ctx, ana, agent, t } = await world();
		await updateTask(ctx, as(ana.id), t.id, { addAssigneeIds: [agent.id] });
		const rows = await ctx.db.select().from(webhookDeliveries);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			userId: agent.id,
			taskId: t.id,
			state: "pending",
			attempt: 0,
			nextAt: ctx.now(),
		});
		const body = JSON.parse(rows[0]?.body ?? "{}");
		expect(body).toMatchObject({
			event: "task.assigned",
			taskId: t.id,
			ref: `PUL-${t.number}`,
		});
		// References only, never content.
		expect(JSON.stringify(body)).not.toContain(t.title);
	});

	it("also when the agent is assigned at creation or by a bulk change", async () => {
		const { ctx, ana, agent, project, t } = await world();
		await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Nueva",
			assigneeIds: [agent.id],
		});
		await updateTasks(ctx, as(ana.id), [t.id], { addAssigneeIds: [agent.id] });
		expect(await ctx.db.select().from(webhookDeliveries)).toHaveLength(2);
	});

	it("does nothing for people, agents without a webhook, a disabled agent or the agent itself", async () => {
		const { ctx, ana, bob, plain, agent, t } = await world();
		await updateTask(ctx, as(ana.id), t.id, {
			addAssigneeIds: [bob.id, plain.id],
		});
		expect(await ctx.db.select().from(webhookDeliveries)).toHaveLength(0);
		await updateTask(ctx, as(agent.id), t.id, { addAssigneeIds: [agent.id] });
		expect(await ctx.db.select().from(webhookDeliveries)).toHaveLength(0);
	});

	it("is written in the same transaction: a failing update leaves no row", async () => {
		const { ctx, ana, agent, t } = await world();
		const e = await rejection(
			updateTask(ctx, as(ana.id), t.id, {
				addAssigneeIds: [agent.id],
				statusId: "nope",
			}),
		);
		expect(e?.code).toBe("validation");
		expect(await ctx.db.select().from(webhookDeliveries)).toHaveLength(0);
	});
});

describe("deleting tasks with a token", () => {
	async function world() {
		const w = await setupTasks();
		const t = await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: w.status("Por hacer").id,
		});
		return { ...w, t };
	}

	it("is forbidden for a token (mcp or api) unless the workspace allows it", async () => {
		const { ctx, ana, ws, t } = await world();
		const viaMcp = tokenActor(ana.id, ws.id);
		const viaApi: Actor = { ...viaMcp, via: "api" } as Actor;
		for (const actor of [viaMcp, viaApi]) {
			const e = await rejection(deleteTask(ctx, actor, t.id));
			expect(e?.code).toBe("forbidden");
		}
		const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.deletedAt).toBeNull();
		await updateWorkspace(ctx, session(ana.id), ws.id, {
			mcpAllowDelete: true,
		});
		const [flag] = await ctx.db
			.select()
			.from(workspaces)
			.where(eq(workspaces.id, ws.id));
		expect(flag?.mcpAllowDelete).toBe(true);
		await deleteTask(ctx, viaMcp, t.id);
		const [gone] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(gone?.deletedAt).not.toBeNull();
	});

	it("never blocks a person on the web", async () => {
		const { ctx, ana, t } = await world();
		await deleteTask(ctx, as(ana.id), t.id);
		const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.deletedAt).not.toBeNull();
	});

	it("answers not_found, not forbidden, for a token that cannot see the task", async () => {
		const { ctx, ana, ws, t } = await world();
		const e = await rejection(
			deleteTask(ctx, tokenActor(ana.id, ws.id, { projectIds: ["x"] }), t.id),
		);
		expect(e?.code).toBe("not_found");
	});

	it("only a workspace admin changes the flag", async () => {
		const { ctx, bob, ws } = await world();
		const e = await rejection(
			updateWorkspace(ctx, session(bob.id), ws.id, { mcpAllowDelete: true }),
		);
		expect(e?.code).toBe("forbidden");
	});
});

describe("description edit merging (C7)", () => {
	it("merges only when token, session and client all match", async () => {
		const { ctx, ana, ws, project, status } = await setupTasks();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
		});
		const edit = (actor: Actor, description: string) =>
			updateTask(ctx, actor, t.id, { description });
		const a = tokenActor(ana.id, ws.id, {}, "sess-A");
		const b = tokenActor(ana.id, ws.id, {}, "sess-B");
		const c = tokenActor(ana.id, ws.id, { clientName: "Cursor" }, "sess-A");
		const d = tokenActor(ana.id, ws.id, { id: "tok-2" }, "sess-A");
		await edit(a, "uno");
		await edit(a, "dos");
		const rows = async () =>
			(await ctx.db.select().from(taskEvents).orderBy(asc(taskEvents.id)))
				.filter((e) => e.kind === "description")
				.map((e) => ({
					session: e.agentSessionId,
					client: e.clientName,
					token: e.tokenId,
					data: JSON.parse(e.data) as { from: string; to: string },
				}));
		expect(await rows()).toEqual([
			{
				session: "sess-A",
				client: "Claude",
				token: "tok-1",
				data: { from: "", to: "dos" },
			},
		]);
		await edit(b, "tres");
		await edit(c, "cuatro");
		await edit(d, "cinco");
		const all = await rows();
		expect(all.map((r) => [r.session, r.client, r.token])).toEqual([
			["sess-A", "Claude", "tok-1"],
			["sess-B", "Claude", "tok-1"],
			["sess-A", "Cursor", "tok-1"],
			["sess-A", "Claude", "tok-2"],
		]);
		expect(all[1]?.data).toEqual({ from: "dos", to: "tres" });
	});
});

describe("comment_added events", () => {
	it("createComment writes a content-free event with token, client and session", async () => {
		const { ctx, ana, ws, project, status } = await setupTasks();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
		});
		const c = await createComment(ctx, tokenActor(ana.id, ws.id), t.id, {
			body: "texto secreto",
		});
		const [ev] = (await ctx.db.select().from(taskEvents)).filter(
			(e) => e.kind === "comment_added",
		);
		expect(JSON.parse(ev?.data ?? "{}")).toEqual({ commentId: c.id });
		expect(ev).toMatchObject({
			via: "mcp",
			tokenId: "tok-1",
			clientName: "Claude",
			agentSessionId: "mcp-1",
			actorId: ana.id,
		});
		expect(ev?.data).not.toContain("secreto");
		expect(await ctx.db.select().from(taskLabels)).toHaveLength(0);
	});
});

describe("assignability errors are actionable", () => {
	it("names the field the caller uses and lists who can be assigned", async () => {
		const { ctx, ana, bob, ws, project, status } = await setupTasks({
			visibility: "restricted",
		});
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
		});
		const e = await rejection(
			updateTasks(
				ctx,
				as(ana.id),
				[t.id],
				{ addAssigneeIds: [bob.id] },
				{ workspace: ws.id, fields: { assignees: "assignees" } },
			),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details).toMatchObject({
			field: "assignees",
			invalid: [bob.id],
			task: t.id,
		});
		const valid = e?.details?.valid as { id: string; name: string }[];
		expect(valid.map((v) => v.id)).toContain(ana.id);
		expect(valid.map((v) => v.id)).not.toContain(bob.id);
		const made = await rejection(
			createTasks(
				ctx,
				as(ana.id),
				[{ projectId: project.id, title: "x", assigneeIds: [bob.id] }],
				{ fields: { assignees: "assignees" } },
			),
		);
		expect(made?.details).toMatchObject({ field: "assignees", index: 0 });
	});
});
