import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { commentMentions, taskAssignees } from "../db/schema";
import { seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createAgent } from "./agents";
import { createComment } from "./comments";
import { listMembers } from "./members";
import { listProjectPeople } from "./people";
import { createPresence } from "./presence";
import { searchTasks } from "./taskSearch";
import { createTask, updateTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const bot = await createAgent(s.ctx, as(s.ana.id), {
		workspaceId: s.ws.id,
		name: "Triage bot",
		avatarColor: "violet",
	});
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
	});
	return { ...s, bot, task };
}

describe("agents are picked like people", () => {
	it("can be assigned at creation and later, and show in the assignee filter", async () => {
		const { ctx, ana, ws, project, bot, task } = await setup();
		const made = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "For the agent",
			assigneeIds: [bot.id],
		});
		expect(made.assigneeIds).toEqual([bot.id]);
		await updateTask(ctx, as(ana.id), task.id, { addAssigneeIds: [bot.id] });
		const rows = await ctx.db
			.select()
			.from(taskAssignees)
			.where(eq(taskAssignees.userId, bot.id));
		expect(rows).toHaveLength(2);
		const found = await searchTasks(ctx, as(ana.id), {
			workspaceId: ws.id,
			filter: {
				conditions: [{ field: "assignee", op: "is", values: [bot.id] }],
			},
			sort: { field: "number", dir: "asc" },
			today: "2026-01-01",
			limit: 50,
		});
		expect(found.items.map((t) => t.id).sort()).toEqual(
			[made.id, task.id].sort(),
		);
	});

	it("an agent without access to a restricted project cannot be assigned there", async () => {
		const s = await setupTasks({ visibility: "restricted" });
		const bot = await createAgent(s.ctx, as(s.ana.id), {
			workspaceId: s.ws.id,
			name: "Bot",
		});
		const e = await rejection(
			createTask(s.ctx, as(s.ana.id), {
				projectId: s.project.id,
				title: "x",
				assigneeIds: [bot.id],
			}),
		);
		expect(e).toMatchObject({
			code: "validation",
			details: { field: "assigneeIds", invalid: [bot.id] },
		});
		const granted = await createAgent(s.ctx, as(s.ana.id), {
			workspaceId: s.ws.id,
			name: "Bot 2",
			projectIds: [s.project.id],
		});
		const ok = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "x",
			assigneeIds: [granted.id],
		});
		expect(ok.assigneeIds).toEqual([granted.id]);
	});

	it("can be mentioned in a comment", async () => {
		const { ctx, bob, bot, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, {
			body: `Look at this <@${bot.id}>`,
		});
		expect(c.mentionIds).toEqual([bot.id]);
		const stored = await ctx.db
			.select()
			.from(commentMentions)
			.where(eq(commentMentions.userId, bot.id));
		expect(stored).toHaveLength(1);
	});

	it("a disabled-free agent with no access cannot be mentioned in a restricted project", async () => {
		const s = await setupTasks({ visibility: "restricted" });
		const task = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
		});
		const bot = await createAgent(s.ctx, as(s.ana.id), {
			workspaceId: s.ws.id,
			name: "Bot",
		});
		const e = await rejection(
			createComment(s.ctx, as(s.ana.id), task.id, {
				body: `hello <@${bot.id}>`,
			}),
		);
		expect(e?.code).toBe("validation");
	});

	it("appears in the people list with kind agent and its colour, and in the member list", async () => {
		const { ctx, ana, ws, project, bot } = await setup();
		const people = await listProjectPeople(ctx, as(ana.id), project.id);
		const me = people.find((p) => p.id === bot.id);
		expect(me).toMatchObject({
			kind: "agent",
			role: "member",
			hasAccess: true,
			avatarColor: "violet",
		});
		const members = await listMembers(ctx, as(ana.id), ws.id);
		expect(members.find((m) => m.user.id === bot.id)).toMatchObject({
			user: { kind: "agent", email: null },
			role: "member",
		});
	});

	it("a person in the people list carries no agent colour", async () => {
		const { ctx, ana, project } = await setup();
		const people = await listProjectPeople(ctx, as(ana.id), project.id);
		const ana2 = people.find((p) => p.id === ana.id);
		expect(ana2?.kind).toBe("person");
		expect(ana2?.avatarColor ?? null).toBeNull();
	});

	it("presence treats an agent connection like a person's", async () => {
		const { bot, project } = await setup();
		let t = 1000;
		const presence = createPresence(() => t);
		const scope = { projectId: project.id };
		const changes = presence.here("c1", bot.id, [scope]);
		expect(changes[0]).toMatchObject({ changed: true, entered: true });
		expect(presence.snapshot(scope).map((p) => p.userId)).toEqual([bot.id]);
		t += 10;
		expect(presence.leave("c1")[0]?.changed).toBe(true);
	});
});
