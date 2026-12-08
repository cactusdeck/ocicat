import type { AdminEvent } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor, ActorToken } from "../ctx";
import { workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import { can, createAccessMemo } from "../policy";
import { seedMembership, seedProject, seedUser } from "../testing/fixtures";
import { countQueries, txStatements } from "../testing/queryCount";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createComment } from "./comments";
import { getProject, listProjects } from "./projects";
import { getTask } from "./taskReads";
import { createTask, createTasks, updateTask } from "./tasks";
import {
	setTokenWriteGuard,
	TOKEN_WRITES_PAUSED,
	type TokenWriteGuard,
	tokenWritesPaused,
} from "./tokenWriteGuard";
import { liftTokenWriteGuard } from "./workspaces";

// The token write pause: an extension may leave a workspace's token writes
// paused while it is not the active one. Without a pause nothing changes.

async function setup() {
	const base = await setupTasks();
	const { ctx, ana, bob, ws, project, status } = base;
	const agent = await seedUser(ctx, { kind: "agent", name: "Bot" });
	await seedMembership(ctx, { workspaceId: ws.id, userId: agent.id });
	const tokenOf = (
		userId: string,
		over: Partial<ActorToken> = {},
		via: "api" | "mcp" = "mcp",
	): Actor => ({
		kind: "user",
		userId,
		via,
		token: {
			id: `tok-${userId}`,
			workspaceId: ws.id,
			scope: "write",
			projectIds: null,
			clientName: null,
			name: "Sandbox",
			...over,
		},
	});
	const bot = tokenOf(agent.id);
	const bobToken = tokenOf(bob.id);
	const task = await createTask(ctx, as(ana.id), {
		projectId: project.id,
		title: "One",
		statusId: status("Por hacer").id,
	});
	const guard = (value: TokenWriteGuard | null) =>
		runTx(ctx, (tx) => setTokenWriteGuard(ctx, tx, as(ana.id), ws.id, value));
	const plugged = (id: string | null) => {
		ctx.hooks.extensionId = id;
	};
	return { ...base, agent, bot, bobToken, task, guard, plugged, tokenOf };
}

const paused = async (p: Promise<unknown>) => {
	const err = await rejection(p);
	expect(err?.code).toBe("forbidden");
	expect(err?.text?.es).toBe(TOKEN_WRITES_PAUSED.es);
	expect(err?.message).toBe(TOKEN_WRITES_PAUSED.en);
	expect(err?.details).toEqual({ reason: "token_writes_paused" });
};

describe("a workspace without a pause", () => {
	it("is what it was: no extension, agent tokens and sessions write", async () => {
		const { ctx, ana, bot, task, project } = await setup();
		expect(ctx.hooks.extensionId).toBeNull();
		await updateTask(ctx, bot, task.id, { title: "Agent" });
		await createComment(ctx, bot, task.id, { body: "hello" });
		await createTask(ctx, bot, { projectId: project.id, title: "Another" });
		await updateTask(ctx, as(ana.id), task.id, { title: "Ana" });
	});
});

describe("a pause of agents' tokens set by «sample»", () => {
	it("while «sample» is the active extension, an agent's token writes", async () => {
		const { ctx, bot, task, guard, plugged } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		plugged("sample");
		const saved = await updateTask(ctx, bot, task.id, { title: "Carries on" });
		expect(saved.title).toBe("Carries on");
	});

	it("with no extension, the agent's token cannot update, comment or create, and says why", async () => {
		const { ctx, bot, task, project, guard } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		await paused(updateTask(ctx, bot, task.id, { title: "No" }));
		await paused(createComment(ctx, bot, task.id, { body: "No" }));
		await paused(createTask(ctx, bot, { projectId: project.id, title: "No" }));
	});

	it("a batch create keeps both languages of the refusal, with the item", async () => {
		const { ctx, bot, project, guard } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		const err = await rejection(
			createTasks(ctx, bot, [{ projectId: project.id, title: "No" }]),
		);
		expect(err?.code).toBe("forbidden");
		expect(err?.text).toEqual(TOKEN_WRITES_PAUSED);
		expect(err?.details).toEqual({ reason: "token_writes_paused", index: 0 });
	});

	it("the agent's token still reads", async () => {
		const { ctx, bot, ws, task, guard } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		expect((await getTask(ctx, bot, ws.id, task.id)).id).toBe(task.id);
		expect((await listProjects(ctx, bot, ws.id)).length).toBeGreaterThan(0);
	});

	it("a person's token writes, and so does the person's web session", async () => {
		const { ctx, bob, bobToken, task, guard } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		await updateTask(ctx, bobToken, task.id, { title: "Token of Bob" });
		await updateTask(ctx, as(bob.id), task.id, { title: "Bob's session" });
	});

	it("another active extension does not lift it", async () => {
		const { ctx, bot, task, guard, plugged } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		plugged("other");
		await paused(updateTask(ctx, bot, task.id, { title: "No" }));
	});

	it("`can` answers false without throwing, and the project's rights say so", async () => {
		const { ctx, bot, ws, project, guard } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		const resource = {
			type: "project" as const,
			workspaceId: ws.id,
			projectId: project.id,
		};
		expect(await can(ctx, bot, "project.write", resource)).toBe(false);
		expect(await can(ctx, bot, "project.read", resource)).toBe(true);
		const detail = await getProject(ctx, bot, ws.id, project.id);
		expect(detail.rights).toEqual({
			comment: false,
			write: false,
			manage: false,
		});
	});

	it("one call with a memo reads the pause once, and a session never reads it", async () => {
		const { ctx, ana, bot, ws, project, guard } = await setup();
		const second = (await seedProject(ctx, { workspaceId: ws.id, key: "TWO" }))
			.project;
		await guard({ extensionId: "sample", who: "agents" });
		const on = (projectId: string) => ({
			type: "project" as const,
			workspaceId: ws.id,
			projectId,
		});
		const memo = createAccessMemo(ctx, bot, ws.id);
		// Warm what any check reads (person, role, projects, grants).
		await can(ctx, bot, "project.read", on(project.id), ctx.db, memo);
		await can(ctx, bot, "project.read", on(second.id), ctx.db, memo);
		const first = await countQueries(ctx, () =>
			can(ctx, bot, "project.write", on(project.id), ctx.db, memo),
		);
		expect(first.result).toBe(false);
		expect(first.queries).toBe(1);
		const rest = await countQueries(ctx, async () => [
			await can(ctx, bot, "project.write", on(second.id), ctx.db, memo),
			await can(ctx, bot, "project.comment", on(project.id), ctx.db, memo),
		]);
		expect(rest).toEqual({ result: [false, false], queries: 0 });
		// A workspace write is paused too.
		expect(
			await can(ctx, bot, "label.manage", {
				type: "workspace",
				workspaceId: ws.id,
			}),
		).toBe(false);
		const session = createAccessMemo(ctx, as(ana.id), ws.id);
		await can(ctx, as(ana.id), "project.read", on(project.id), ctx.db, session);
		const web = await countQueries(ctx, () =>
			can(ctx, as(ana.id), "project.write", on(project.id), ctx.db, session),
		);
		expect(web).toEqual({ result: true, queries: 0 });
	});
});

describe("a pause of every token", () => {
	it("also stops a person's token, never the person's session", async () => {
		const { ctx, bob, bobToken, bot, task, guard } = await setup();
		await guard({ extensionId: "sample", who: "all" });
		await paused(updateTask(ctx, bobToken, task.id, { title: "No" }));
		await paused(updateTask(ctx, bot, task.id, { title: "No" }));
		await updateTask(ctx, as(bob.id), task.id, { title: "Session" });
	});

	it("a token through REST is stopped the same way", async () => {
		const { ctx, bob, task, guard, tokenOf } = await setup();
		await guard({ extensionId: "sample", who: "all" });
		await paused(
			updateTask(ctx, tokenOf(bob.id, {}, "api"), task.id, { title: "No" }),
		);
	});
});

describe("tokenWritesPaused", () => {
	it("is whether a guard is set, its extension is away and it reaches that kind of user", async () => {
		const { ctx, ws, guard } = await setup();
		const hooks = (extensionId: string | null) => ({
			...ctx.hooks,
			extensionId,
		});
		expect(await tokenWritesPaused(ctx.db, hooks(null), ws.id, "agent")).toBe(
			false,
		);
		await guard({ extensionId: "sample", who: "agents" });
		expect(await tokenWritesPaused(ctx.db, hooks(null), ws.id, "agent")).toBe(
			true,
		);
		expect(await tokenWritesPaused(ctx.db, hooks(null), ws.id, "person")).toBe(
			false,
		);
		expect(
			await tokenWritesPaused(ctx.db, hooks("sample"), ws.id, "agent"),
		).toBe(false);
		expect(
			await tokenWritesPaused(ctx.db, hooks("other"), ws.id, "agent"),
		).toBe(true);
		await guard({ extensionId: "sample", who: "all" });
		expect(await tokenWritesPaused(ctx.db, hooks(null), ws.id, "person")).toBe(
			true,
		);
	});
});

describe("setTokenWriteGuard", () => {
	it("with the value it already has, writes nothing and tells nobody", async () => {
		const { ctx, guard } = await setup();
		const seen: AdminEvent[] = [];
		ctx.hooks.adminEvents = [
			async ({ event }) => {
				seen.push(event);
			},
		];
		const writes = async (run: () => Promise<unknown>) =>
			(await txStatements(ctx, run)).filter((sql) => /^\s*update\b/i.test(sql));
		// None to none.
		expect(await writes(() => guard(null))).toEqual([]);
		await guard({ extensionId: "sample", who: "agents" });
		expect(seen.length).toBe(1);
		// The same pause again.
		expect(
			await writes(() => guard({ extensionId: "sample", who: "agents" })),
		).toEqual([]);
		expect(seen.length).toBe(1);
		// Another `who`, or another extension, is a change.
		expect(
			(await writes(() => guard({ extensionId: "sample", who: "all" }))).length,
		).toBe(1);
		expect(
			(await writes(() => guard({ extensionId: "other", who: "all" }))).length,
		).toBe(1);
		expect(seen.map((e) => e.data)).toEqual([
			{ writePause: "agents" },
			{ writePause: "all" },
			{ writePause: "all" },
		]);
	});

	it("writes both columns and tells the listeners settings.changed with writePause", async () => {
		const { ctx, ws, guard } = await setup();
		const seen: AdminEvent[] = [];
		ctx.hooks.adminEvents = [
			async ({ event }) => {
				seen.push(event);
			},
		];
		const columns = async () =>
			(
				await ctx.db
					.select({
						guard: workspaces.tokenWriteGuard,
						who: workspaces.tokenWriteGuardWho,
					})
					.from(workspaces)
					.where(eq(workspaces.id, ws.id))
			)[0];
		await guard({ extensionId: "sample", who: "agents" });
		expect(await columns()).toEqual({ guard: "sample", who: "agents" });
		await guard({ extensionId: "sample", who: "all" });
		expect(await columns()).toEqual({ guard: "sample", who: "all" });
		await guard(null);
		expect(await columns()).toEqual({ guard: null, who: null });
		expect(seen).toEqual(
			["agents", "all", null].map((writePause) => ({
				kind: "settings.changed",
				workspaceId: ws.id,
				projectId: null,
				targetId: ws.id,
				data: { writePause },
			})),
		);
	});
});

describe("liftTokenWriteGuard", () => {
	it("a workspace admin lifts it while its extension is away", async () => {
		const { ctx, ana, bot, task, ws, guard } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		await liftTokenWriteGuard(ctx, as(ana.id), ws.id);
		await updateTask(ctx, bot, task.id, { title: "Once again" });
	});

	it("is a conflict while the extension that set it is active", async () => {
		const { ctx, ana, ws, guard, plugged } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		plugged("sample");
		const err = await rejection(liftTokenWriteGuard(ctx, as(ana.id), ws.id));
		expect(err?.code).toBe("conflict");
	});

	it("a member, and any token, are refused", async () => {
		const { ctx, bob, ws, guard, tokenOf, ana } = await setup();
		await guard({ extensionId: "sample", who: "agents" });
		expect(
			(await rejection(liftTokenWriteGuard(ctx, as(bob.id), ws.id)))?.code,
		).toBe("forbidden");
		expect(
			(await rejection(liftTokenWriteGuard(ctx, tokenOf(ana.id), ws.id)))?.code,
		).toBe("forbidden");
	});

	it("without a pause there is nothing to do and nothing is told", async () => {
		const { ctx, ana, ws } = await setup();
		const seen: AdminEvent[] = [];
		ctx.hooks.adminEvents = [
			async ({ event }) => {
				seen.push(event);
			},
		];
		await liftTokenWriteGuard(ctx, as(ana.id), ws.id);
		expect(seen).toEqual([]);
	});
});
