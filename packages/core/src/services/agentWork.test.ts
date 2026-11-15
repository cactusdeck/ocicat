import { CLAIM_TTL_MS } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	projectMembers,
	projects,
	taskAssignees,
	taskClaims,
	type tasks,
} from "../db/schema";
import {
	makeTaskClaim,
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createAgent } from "./agents";
import {
	claimTask,
	getContext,
	myQueue,
	releaseClaim,
	setAgentInstructions,
} from "./agentWork";
import { getProject, updateProject } from "./projects";
import { deleteStatus } from "./statuses";
import { getTaskById } from "./taskReads";
import { moveTask, updateTask } from "./tasks";

const session = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "s1",
});

/** An actor that arrives with an MCP token of `userId` in workspace `workspaceId`. */
const mcp = (
	userId: string,
	workspaceId: string,
	over: { scope?: "read" | "write"; projectIds?: string[] | null } = {},
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: "mcp-1",
	token: {
		id: `tok-${userId}`,
		workspaceId,
		scope: over.scope ?? "write",
		projectIds: over.projectIds ?? null,
		clientName: "Claude",
		name: "portátil",
	},
});

async function agentsWorld() {
	const w = await setupTasks();
	const mk = (name: string) =>
		createAgent(w.ctx, session(w.ana.id), { workspaceId: w.ws.id, name });
	const bot1 = await mk("Bot uno");
	const bot2 = await mk("Bot dos");
	return { ...w, bot1, bot2 };
}

/** A guest who can read the project through a direct grant and so cannot manage it. */
async function guestWithGrant(
	ctx: Parameters<typeof seedUser>[0],
	workspaceId: string,
	projectId: string,
) {
	const gus = await seedUser(ctx, { name: "Gus" });
	await seedMembership(ctx, { workspaceId, userId: gus.id, role: "guest" });
	await ctx.db
		.insert(projectMembers)
		.values({ projectId, userId: gus.id, createdAt: 1 });
	return gus;
}

async function assign(
	ctx: Parameters<typeof makeTaskClaim>[0],
	taskId: string,
	userId: string,
) {
	await ctx.db.insert(taskAssignees).values({ taskId, userId, createdAt: 1 });
}

describe("myQueue", () => {
	it("lists only the actor's open tasks, by priority then due date", async () => {
		const { ctx, ana, bob, ws, project, status } = await agentsWorld();
		const open = status("Por hacer").id;
		const mk = async (
			title: string,
			over: Partial<typeof tasks.$inferInsert> = {},
			who = ana.id,
		) => {
			const t = await seedTask(ctx, {
				projectId: project.id,
				statusId: open,
				title,
				...over,
			});
			await assign(ctx, t.id, who);
			return t;
		};
		await mk("low-early", { priority: "low", dueDate: "2026-02-01" });
		await mk("urgent-late", { priority: "urgent", dueDate: "2026-09-01" });
		await mk("urgent-early", { priority: "urgent", dueDate: "2026-03-01" });
		await mk("urgent-nodate", { priority: "urgent" });
		await mk("done", { statusId: status("Hecho").id, priority: "urgent" });
		await mk("canceled", { statusId: status("Cancelado").id });
		await mk("deleted", { deletedAt: 5, priority: "urgent" });
		await mk("bobs", { priority: "urgent" }, bob.id);
		const page = await myQueue(ctx, as(ana.id), ws.id, {});
		expect(page.items.map((t) => t.title)).toEqual([
			"urgent-early",
			"urgent-late",
			"urgent-nodate",
			"low-early",
		]);
		expect(page.total).toBe(4);
		expect(page.nextCursor).toBeNull();
	});

	it("narrows to one project when asked (MCP my_queue project); a project the actor cannot read gives nothing", async () => {
		const { ctx, ana, ws, project, status } = await agentsWorld();
		const seeded = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "OTH",
			name: "Otro",
		});
		const other = seeded.project;
		const mk = async (projectId: string, title: string) => {
			const t = await seedTask(ctx, {
				projectId,
				statusId:
					projectId === other.id
						? (seeded.statuses[0]?.id ?? "")
						: status("Por hacer").id,
				title,
			});
			await assign(ctx, t.id, ana.id);
		};
		await mk(project.id, "aqui");
		await mk(other.id, "alli");
		const one = await myQueue(ctx, as(ana.id), ws.id, {
			projectId: project.id,
		});
		expect(one.items.map((t) => t.title)).toEqual(["aqui"]);
		expect(one.total).toBe(1);
		const none = await myQueue(ctx, as(ana.id), ws.id, {
			projectId: "no-such-project",
		});
		expect(none).toEqual({ items: [], total: 0, nextCursor: null });
	});

	it("pages with a cursor and never repeats a task", async () => {
		const { ctx, ana, ws, project, status } = await agentsWorld();
		for (let i = 0; i < 5; i++) {
			const t = await seedTask(ctx, {
				projectId: project.id,
				statusId: status("Por hacer").id,
				title: `T${i}`,
			});
			await assign(ctx, t.id, ana.id);
		}
		const first = await myQueue(ctx, as(ana.id), ws.id, { limit: 2 });
		expect(first.items).toHaveLength(2);
		expect(first.nextCursor).not.toBeNull();
		const second = await myQueue(ctx, as(ana.id), ws.id, {
			limit: 2,
			cursor: first.nextCursor ?? "",
		});
		const third = await myQueue(ctx, as(ana.id), ws.id, {
			limit: 2,
			cursor: second.nextCursor ?? "",
		});
		const ids = [...first.items, ...second.items, ...third.items].map(
			(t) => t.id,
		);
		expect(new Set(ids).size).toBe(5);
		expect(third.nextCursor).toBeNull();
		const bad = await rejection(
			myQueue(ctx, as(ana.id), ws.id, { cursor: "???" }),
		);
		expect(bad?.code).toBe("validation");
	});

	it("leaves out projects the token cannot see and shows the claim", async () => {
		const { ctx, ana, ws, project, status, bot1 } = await agentsWorld();
		const other = (await seedProject(ctx, { workspaceId: ws.id, key: "OTH" }))
			.project;
		const otherStatus = await ctx.db.query.statuses.findFirst({
			where: (s, { eq: e }) => e(s.projectId, other.id),
		});
		const a = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
			title: "in PUL",
		});
		const b = await seedTask(ctx, {
			projectId: other.id,
			statusId: otherStatus?.id ?? "",
			title: "in OTH",
		});
		await assign(ctx, a.id, bot1.id);
		await assign(ctx, b.id, bot1.id);
		await makeTaskClaim(ctx, {
			taskId: a.id,
			userId: bot1.id,
			expiresAt: ctx.now() + 60_000,
		});
		const actor = mcp(bot1.id, ws.id, { projectIds: [project.id] });
		const page = await myQueue(ctx, actor, ws.id, {});
		expect(page.items.map((t) => t.title)).toEqual(["in PUL"]);
		expect(page.items[0]?.claim?.userId).toBe(bot1.id);
		expect(page.items[0]?.claim?.name).toBe("Bot uno");
		expect(ana.id).not.toBe(bot1.id);
	});

	it("does not exist for someone outside the workspace", async () => {
		const { ctx, ws } = await agentsWorld();
		const stranger = await seedUser(ctx, { name: "Zoe" });
		const e = await rejection(myQueue(ctx, as(stranger.id), ws.id, {}));
		expect(e?.code).toBe("not_found");
	});
});

describe("claimTask / releaseClaim", () => {
	async function world() {
		const w = await agentsWorld();
		const t = await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: w.status("Por hacer").id,
			title: "Claimable",
		});
		const a1 = mcp(w.bot1.id, w.ws.id);
		const a2 = mcp(w.bot2.id, w.ws.id);
		return { ...w, t, a1, a2 };
	}

	it("takes a task for CLAIM_TTL_MS and renews it for the holder", async () => {
		const { ctx, t, a1 } = await world();
		const first = await claimTask(ctx, a1, t.id);
		expect(first.expiresAt).toBe(ctx.now() + CLAIM_TTL_MS);
		expect(first.task.claim?.name).toBe("Bot uno");
		ctx.advance(10 * 60_000);
		const again = await claimTask(ctx, a1, t.id);
		expect(again.expiresAt).toBe(ctx.now() + CLAIM_TTL_MS);
		const rows = await ctx.db.select().from(taskClaims);
		expect(rows).toHaveLength(1);
	});

	it("answers conflict with who and until when to a second agent", async () => {
		const { ctx, t, a1, a2, bot1 } = await world();
		const first = await claimTask(ctx, a1, t.id);
		const e = await rejection(claimTask(ctx, a2, t.id));
		expect(e?.code).toBe("conflict");
		expect(e?.details).toMatchObject({
			claimedBy: { userId: bot1.id, name: "Bot uno" },
			expiresAt: first.expiresAt,
		});
	});

	it("lets another agent take it once the claim has expired (lazy expiry)", async () => {
		const { ctx, t, a1, a2, bot2 } = await world();
		await claimTask(ctx, a1, t.id);
		ctx.advance(CLAIM_TTL_MS);
		const detail = await getTaskById(ctx, a2, t.id);
		expect(detail.claim ?? null).toBeNull();
		const took = await claimTask(ctx, a2, t.id);
		expect(took.task.claim?.userId).toBe(bot2.id);
		const rows = await ctx.db.select().from(taskClaims);
		expect(rows.map((r) => r.userId)).toEqual([bot2.id]);
	});

	it("resolves PUL-n inside the token's workspace and needs write access", async () => {
		const { ctx, t, ws, bot1 } = await world();
		const ok = await claimTask(ctx, mcp(bot1.id, ws.id), `PUL-${t.number}`);
		expect(ok.task.id).toBe(t.id);
		const reader = mcp(bot1.id, ws.id, { scope: "read" });
		const e = await rejection(claimTask(ctx, reader, t.id));
		expect(e?.code).toBe("forbidden");
		const hidden = mcp(bot1.id, ws.id, { projectIds: ["nope"] });
		const e2 = await rejection(claimTask(ctx, hidden, t.id));
		expect(e2?.code).toBe("not_found");
	});

	it("refuses a closed task", async () => {
		const { ctx, a1, project, status } = await world();
		const done = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Hecho").id,
		});
		const e = await rejection(claimTask(ctx, a1, done.id));
		expect(e?.code).toBe("conflict");
	});

	it("releases the claim: the holder can, another agent cannot, an admin can", async () => {
		const { ctx, t, a1, a2, ana } = await world();
		await claimTask(ctx, a1, t.id);
		const e = await rejection(releaseClaim(ctx, a2, t.id));
		expect(e?.code).toBe("forbidden");
		expect(await ctx.db.select().from(taskClaims)).toHaveLength(1);
		expect(await releaseClaim(ctx, a1, t.id)).toEqual({ released: true });
		expect(await releaseClaim(ctx, a1, t.id)).toEqual({ released: false });
		await claimTask(ctx, a1, t.id);
		expect(await releaseClaim(ctx, as(ana.id), t.id)).toEqual({
			released: true,
		});
	});

	it("is released when the task moves to done or canceled, by any of the four paths", async () => {
		const { ctx, a1, bot1, ana, project, status } = await world();
		const mkClaimed = async () => {
			const t = await seedTask(ctx, {
				projectId: project.id,
				statusId: status("En curso").id,
			});
			await claimTask(ctx, a1, t.id);
			return t;
		};
		const count = async (id: string) =>
			(await ctx.db.select().from(taskClaims).where(eq(taskClaims.taskId, id)))
				.length;
		const viaMove = await mkClaimed();
		await moveTask(ctx, as(ana.id), viaMove.id, {
			statusId: status("Hecho").id,
		});
		expect(await count(viaMove.id)).toBe(0);
		const viaUpdate = await mkClaimed();
		await updateTask(ctx, as(ana.id), viaUpdate.id, {
			statusId: status("Cancelado").id,
		});
		expect(await count(viaUpdate.id)).toBe(0);
		const stays = await mkClaimed();
		await updateTask(ctx, as(ana.id), stays.id, {
			statusId: status("En revisión").id,
		});
		expect(await count(stays.id)).toBe(1);
		// Replacing a status folds its tasks into a closing one.
		const inReview = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("En revisión").id,
		});
		await claimTask(ctx, a1, inReview.id);
		await deleteStatus(ctx, as(ana.id), status("En revisión").id, {
			replacementStatusId: status("Hecho").id,
		});
		expect(await count(inReview.id)).toBe(0);
		expect(await count(stays.id)).toBe(0);
		expect(bot1.id).toBeTruthy();
	});

	it("does not lock a person: editing a claimed task still works and the claim stays", async () => {
		const { ctx, t, a1, ana } = await world();
		await claimTask(ctx, a1, t.id);
		const out = await updateTask(ctx, as(ana.id), t.id, { title: "Nuevo" });
		expect(out.title).toBe("Nuevo");
		expect(out.claim?.name).toBe("Bot uno");
	});
});

describe("getContext / setAgentInstructions", () => {
	it("returns the project, its instructions, statuses and workspace labels", async () => {
		const { ctx, ana, ws, project } = await agentsWorld();
		await seedLabel(ctx, { workspaceId: ws.id, name: "bug" });
		await setAgentInstructions(
			ctx,
			as(ana.id),
			project.id,
			"Responde en español.",
		);
		const actor = mcp(ana.id, ws.id);
		const out = await getContext(ctx, actor, "pul");
		expect(out.project.key).toBe("PUL");
		expect(out.instructions).toBe("Responde en español.");
		expect(out.statuses.map((s) => s.name)).toEqual([
			"Por hacer",
			"En curso",
			"En revisión",
			"Hecho",
			"Cancelado",
		]);
		expect(out.labels.map((l) => l.name)).toEqual(["bug"]);
		const byId = await getContext(ctx, as(ana.id), project.id);
		expect(byId.project.id).toBe(project.id);
	});

	it("never reveals a hidden project: a key is a validation error, an id is not_found", async () => {
		const { ctx, ws, bob } = await setupTasks({ visibility: "restricted" });
		const e = await rejection(getContext(ctx, mcp(bob.id, ws.id), "PUL"));
		expect(e?.code).toBe("validation");
		const direct = await rejection(
			getContext(ctx, as(bob.id), "missing-project-id"),
		);
		expect(direct?.code).toBe("not_found");
	});

	it("needs project.manage to set instructions and caps them at 20,000 characters", async () => {
		const { ctx, ana, ws, project } = await agentsWorld();
		const gus = await guestWithGrant(ctx, ws.id, project.id);
		const denied = await rejection(
			setAgentInstructions(ctx, as(gus.id), project.id, "hola"),
		);
		expect(denied?.code).toBe("forbidden");
		const viaToken = await rejection(
			setAgentInstructions(ctx, mcp(ana.id, ws.id), project.id, "hola"),
		);
		expect(viaToken?.code).toBe("forbidden");
		const long = await rejection(
			setAgentInstructions(ctx, as(ana.id), project.id, "x".repeat(20_001)),
		);
		expect(long?.code).toBe("validation");
		await setAgentInstructions(ctx, as(ana.id), project.id, "x".repeat(20_000));
		const [row] = await ctx.db
			.select()
			.from(projects)
			.where(eq(projects.id, project.id));
		expect(row?.agentInstructions).toHaveLength(20_000);
		const detail = await getProject(ctx, as(ana.id), ws.id, project.id);
		expect(detail.agentInstructions).toHaveLength(20_000);
	});

	it("updateProject accepts agentInstructions too and a member cannot", async () => {
		const { ctx, ana, ws, project } = await agentsWorld();
		const gus = await guestWithGrant(ctx, ws.id, project.id);
		await updateProject(ctx, as(ana.id), project.id, {
			agentInstructions: "via update",
		});
		const [row] = await ctx.db
			.select()
			.from(projects)
			.where(eq(projects.id, project.id));
		expect(row?.agentInstructions).toBe("via update");
		const e = await rejection(
			updateProject(ctx, as(gus.id), project.id, { agentInstructions: "x" }),
		);
		expect(e?.code).toBe("forbidden");
	});
});
