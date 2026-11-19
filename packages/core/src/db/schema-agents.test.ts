import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	expectDefined,
	makeAgentWebhook,
	makeApiToken,
	makeOauthClient,
	makeOauthCode,
	makeOauthRefresh,
	makeTaskClaim,
	makeWebhookDelivery,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, openTestDb, testDialect } from "../testing/harness";
import { replayTables } from "../testing/replay";
import { isUniqueViolation } from "./errors";
import { migrate } from "./migrate";
import { migrations } from "./migrations.generated";
import {
	agentWebhooks,
	apiTokens,
	oauthClients,
	oauthCodes,
	oauthRefresh,
	projects,
	taskClaims,
	taskEvents,
	tasks,
	users,
	webhookDeliveries,
	workspaces,
} from "./schema";

const rejection = async (p: PromiseLike<unknown>) =>
	Promise.resolve(p).then(
		() => null,
		(e: unknown) => e,
	);

const TAG = "tokens_agents";

// The SQLite migration history (replayTables reads SQLite catalogs); the
// PostgreSQL history starts at its one base migration (migrate.test.ts).
describe.skipIf(testDialect() === "postgres")(
	"the tokens and agents migration",
	() => {
		it("keeps the data of a plan-04 database (later migrations apply after it)", async () => {
			const index = migrations.findIndex((m) => m.tag.endsWith(`_${TAG}`));
			expect(index).toBeGreaterThan(0);
			const db = await openTestDb();
			await migrate(db, { migrations: migrations.slice(0, index) });
			const src = await createTestCtx();
			const ws = await seedWorkspace(src);
			const user = await seedUser(src);
			const { project, statuses: sts } = await seedProject(src, {
				workspaceId: ws.id,
			});
			const task = await seedTask(src, {
				projectId: project.id,
				statusId: expectDefined(sts[0]).id,
			});
			await replayTables(src.db, db, [
				"users",
				"workspaces",
				"projects",
				"project_keys",
				"statuses",
				"tasks",
			]);
			const { applied } = await migrate(db);
			expect(applied).toHaveLength(migrations.length - index);
			expect(applied[0]).toMatch(new RegExp(`_${TAG}$`));
			expect(await db.select().from(tasks)).toEqual([
				{
					...task,
					type: "task",
					epicId: null,
					cycleId: null,
					milestoneId: null,
				}, // columns added by 0010_task_types, 0013_cycles and 0014_milestones
			]);
			const [p] = await db.select().from(projects);
			expect(p?.agentInstructions).toBe("");
			const [w] = await db.select().from(workspaces);
			expect(w?.mcpAllowDelete).toBe(false);
			const [u] = await db.select().from(users).where(eq(users.id, user.id));
			expect(u?.avatarColor).toBeNull();
		});
	},
);

describe("api_tokens", () => {
	it("rejects a repeated prefix", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const base = { userId: user.id, workspaceId: ws.id };
		await makeApiToken(ctx, { ...base, prefix: "abcd1234" });
		const err = await rejection(
			makeApiToken(ctx, { ...base, prefix: "abcd1234" }),
		);
		expect(isUniqueViolation(err)).toBe(true);
	});

	it("goes away with its person and with its workspace", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const ws2 = await seedWorkspace(ctx);
		const ana = await seedUser(ctx);
		const bo = await seedUser(ctx);
		await makeApiToken(ctx, { userId: ana.id, workspaceId: ws.id });
		const kept = await makeApiToken(ctx, { userId: bo.id, workspaceId: ws.id });
		const other = await makeApiToken(ctx, {
			userId: bo.id,
			workspaceId: ws2.id,
		});
		await ctx.db.delete(users).where(eq(users.id, ana.id));
		expect(await ctx.db.select().from(apiTokens)).toHaveLength(2);
		await ctx.db.delete(workspaces).where(eq(workspaces.id, ws2.id));
		expect(await ctx.db.select().from(apiTokens)).toEqual([kept]);
		expect(other.workspaceId).toBe(ws2.id);
	});

	it("keeps the token when its OAuth client is deleted", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const client = await makeOauthClient(ctx);
		const token = await makeApiToken(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			kind: "oauth",
			clientId: client.id,
		});
		await ctx.db.delete(oauthClients).where(eq(oauthClients.id, client.id));
		expect(await ctx.db.select().from(apiTokens)).toEqual([
			{ ...token, clientId: null },
		]);
	});
});

describe("OAuth tables", () => {
	it("deletes refresh rows with their token", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const token = await makeApiToken(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			kind: "oauth",
		});
		await makeOauthRefresh(ctx, { tokenId: token.id });
		await ctx.db.delete(apiTokens).where(eq(apiTokens.id, token.id));
		expect(await ctx.db.select().from(oauthRefresh)).toEqual([]);
	});

	it("deletes codes with the client or the person", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const a = await makeOauthClient(ctx);
		const b = await makeOauthClient(ctx);
		const base = { userId: user.id, workspaceId: ws.id };
		await makeOauthCode(ctx, { ...base, clientId: a.id });
		await makeOauthCode(ctx, { ...base, clientId: b.id });
		await ctx.db.delete(oauthClients).where(eq(oauthClients.id, a.id));
		expect(await ctx.db.select().from(oauthCodes)).toHaveLength(1);
		await ctx.db.delete(users).where(eq(users.id, user.id));
		expect(await ctx.db.select().from(oauthCodes)).toEqual([]);
	});

	it("rejects a repeated code hash", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const client = await makeOauthClient(ctx);
		const base = { userId: user.id, workspaceId: ws.id, clientId: client.id };
		await makeOauthCode(ctx, { ...base, hash: "h1" });
		expect(
			await rejection(makeOauthCode(ctx, { ...base, hash: "h1" })),
		).not.toBeNull();
	});
});

describe("task_claims", () => {
	it("allows one claim per task and deletes it with the task or the person", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const ana = await seedUser(ctx);
		const bo = await seedUser(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const statusId = expectDefined(sts[0]).id;
		const t1 = await seedTask(ctx, { projectId: project.id, statusId });
		const t2 = await seedTask(ctx, { projectId: project.id, statusId });
		await makeTaskClaim(ctx, { taskId: t1.id, userId: ana.id });
		await makeTaskClaim(ctx, { taskId: t2.id, userId: bo.id });
		expect(
			await rejection(makeTaskClaim(ctx, { taskId: t1.id, userId: bo.id })),
		).not.toBeNull();
		await ctx.db.delete(users).where(eq(users.id, ana.id));
		expect(await ctx.db.select().from(taskClaims)).toHaveLength(1);
		await ctx.db.delete(tasks).where(eq(tasks.id, t2.id));
		expect(await ctx.db.select().from(taskClaims)).toEqual([]);
	});
});

describe("agent webhooks and deliveries", () => {
	it("keeps one webhook per agent and deletes it with the agent", async () => {
		const ctx = await createTestCtx();
		const agent = await seedUser(ctx, { kind: "agent", email: null });
		await makeAgentWebhook(ctx, { userId: agent.id });
		expect(
			await rejection(makeAgentWebhook(ctx, { userId: agent.id })),
		).not.toBeNull();
		await ctx.db.delete(users).where(eq(users.id, agent.id));
		expect(await ctx.db.select().from(agentWebhooks)).toEqual([]);
	});

	it("deletes pending deliveries with the task or the agent", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const agent = await seedUser(ctx, { kind: "agent", email: null });
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const statusId = expectDefined(sts[0]).id;
		const t1 = await seedTask(ctx, { projectId: project.id, statusId });
		const t2 = await seedTask(ctx, { projectId: project.id, statusId });
		await makeWebhookDelivery(ctx, { userId: agent.id, taskId: t1.id });
		await makeWebhookDelivery(ctx, { userId: agent.id, taskId: t2.id });
		await ctx.db.delete(tasks).where(eq(tasks.id, t1.id));
		expect(await ctx.db.select().from(webhookDeliveries)).toHaveLength(1);
		await ctx.db.delete(users).where(eq(users.id, agent.id));
		expect(await ctx.db.select().from(webhookDeliveries)).toEqual([]);
	});
});

describe("task_events additions", () => {
	it("stores the token name and the undoing event, and both go with the task", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const task = await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(sts[0]).id,
		});
		const row = {
			taskId: task.id,
			via: "mcp",
			kind: "title",
			data: "{}",
			createdAt: 1,
			tokenName: "portatil",
		};
		await ctx.db.insert(taskEvents).values([
			{ id: "e1", ...row, undoneBy: "e2" },
			{ id: "e2", ...row, undoneBy: null },
		]);
		const [e1] = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.id, "e1"));
		expect(e1?.undoneBy).toBe("e2");
		expect(e1?.tokenName).toBe("portatil");
		await ctx.db.delete(tasks).where(eq(tasks.id, task.id));
		expect(await ctx.db.select().from(taskEvents)).toEqual([]);
	});
});
