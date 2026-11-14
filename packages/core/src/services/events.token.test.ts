import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor, ActorToken } from "../ctx";
import { taskEvents } from "../db/schema";
import { seedTask } from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { createTask, updateTask } from "./tasks";

async function setup() {
	const base = await setupTasks();
	const { ctx, ana, ws, project, status } = base;
	const task = await seedTask(ctx, {
		projectId: project.id,
		statusId: status("Por hacer").id,
	});
	const tokenActor = (
		over: {
			token?: Partial<ActorToken>;
			agentSessionId?: string;
			via?: "api" | "mcp";
		} = {},
	): Actor => ({
		kind: "user",
		userId: ana.id,
		via: over.via ?? "mcp",
		...(over.agentSessionId ? { agentSessionId: over.agentSessionId } : {}),
		token: {
			id: "tok-1",
			workspaceId: ws.id,
			scope: "write",
			projectIds: null,
			clientName: "Claude Code",
			name: "Laptop",
			...over.token,
		},
	});
	const events = (kind?: string) =>
		ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, task.id))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
			.then((rows) => rows.filter((r) => !kind || r.kind === kind));
	return { ...base, task, tokenActor, events };
}

describe("history records where a change came from", () => {
	it("stores token id and name, client and agent session from the actor", async () => {
		const { ctx, task, tokenActor, events } = await setup();
		await updateTask(ctx, tokenActor({ agentSessionId: "sess-1" }), task.id, {
			title: "Nuevo",
		});
		const [e] = await events("title");
		expect(e).toMatchObject({
			via: "mcp",
			tokenId: "tok-1",
			tokenName: "Laptop",
			clientName: "Claude Code",
			agentSessionId: "sess-1",
		});
	});

	it("a REST token has token and client but no agent session", async () => {
		const { ctx, task, tokenActor, events } = await setup();
		await updateTask(ctx, tokenActor({ via: "api" }), task.id, {
			title: "Por REST",
		});
		const [e] = await events("title");
		expect(e).toMatchObject({
			via: "api",
			tokenId: "tok-1",
			agentSessionId: null,
		});
	});

	it("a cookie session leaves all of them null", async () => {
		const { ctx, ana, task, events } = await setup();
		await updateTask(ctx, as(ana.id), task.id, { title: "Desde la web" });
		const [e] = await events("title");
		expect(e).toMatchObject({
			via: "web",
			tokenId: null,
			tokenName: null,
			clientName: null,
			agentSessionId: null,
		});
	});

	it("a created task records them too (the batch writer is the same)", async () => {
		const { ctx, project, tokenActor } = await setup();
		const t = await createTask(ctx, tokenActor({ agentSessionId: "sess-2" }), {
			projectId: project.id,
			title: "Hecha por agente",
		});
		const rows = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, t.id));
		expect(rows.length).toBeGreaterThan(0);
		for (const r of rows)
			expect(r).toMatchObject({ tokenId: "tok-1", agentSessionId: "sess-2" });
	});
});

describe("description edits merge only inside the same token, client and agent session", () => {
	const edit = (
		ctx: Parameters<typeof updateTask>[0],
		actor: Actor,
		id: string,
		description: string,
	) => updateTask(ctx, actor, id, { description });

	it("same token, session and client: merged into one event", async () => {
		const { ctx, task, tokenActor, events } = await setup();
		const a = tokenActor({ agentSessionId: "s1" });
		await edit(ctx, a, task.id, "uno");
		await edit(ctx, a, task.id, "dos");
		const ev = await events("description");
		expect(ev).toHaveLength(1);
		expect(JSON.parse(ev[0]?.data ?? "{}")).toEqual({ from: "", to: "dos" });
	});

	it("another agent session: its own event, the first keeps its session", async () => {
		const { ctx, task, tokenActor, events } = await setup();
		await edit(ctx, tokenActor({ agentSessionId: "s1" }), task.id, "uno");
		await edit(ctx, tokenActor({ agentSessionId: "s2" }), task.id, "dos");
		const ev = await events("description");
		expect(ev.map((e) => e.agentSessionId)).toEqual(["s1", "s2"]);
		expect(JSON.parse(ev[0]?.data ?? "{}")).toEqual({ from: "", to: "uno" });
		expect(JSON.parse(ev[1]?.data ?? "{}")).toEqual({ from: "uno", to: "dos" });
	});

	it("another token of the same person: not merged", async () => {
		const { ctx, task, tokenActor, events } = await setup();
		await edit(ctx, tokenActor({ token: { id: "tok-1" } }), task.id, "uno");
		await edit(ctx, tokenActor({ token: { id: "tok-2" } }), task.id, "dos");
		expect(await events("description")).toHaveLength(2);
	});

	it("another client name: not merged", async () => {
		const { ctx, task, tokenActor, events } = await setup();
		await edit(
			ctx,
			tokenActor({ token: { clientName: "Cursor" } }),
			task.id,
			"uno",
		);
		await edit(
			ctx,
			tokenActor({ token: { clientName: "Claude Code" } }),
			task.id,
			"dos",
		);
		expect(await events("description")).toHaveLength(2);
	});

	it("the person's own web edit does not swallow an agent's edit, nor the reverse", async () => {
		const { ctx, ana, task, tokenActor, events } = await setup();
		await edit(ctx, as(ana.id), task.id, "web");
		await edit(ctx, tokenActor(), task.id, "agente");
		await edit(ctx, as(ana.id), task.id, "web otra vez");
		expect(await events("description")).toHaveLength(3);
	});
});
