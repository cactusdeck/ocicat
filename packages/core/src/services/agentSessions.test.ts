import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { seedTask, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listAgentSessions } from "./agentSessions";
import { createTask, updateTask } from "./tasks";
import { undoSession } from "./undo";

const tokenActor = (
	userId: string,
	workspaceId: string,
	sessionId: string,
	over: { clientName?: string | null; name?: string } = {},
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: sessionId,
	token: {
		id: `tok-${userId}`,
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: over.clientName ?? "Claude",
		name: over.name ?? "portátil",
	},
});

async function world() {
	const w = await setupTasks();
	const t = await seedTask(w.ctx, {
		projectId: w.project.id,
		statusId: w.status("Por hacer").id,
		title: "Original",
	});
	return { ...w, t };
}

describe("listAgentSessions", () => {
	it("groups the token's changes by session with first and last instants and a count of changes", async () => {
		const w = await world();
		const agent = tokenActor(w.bob.id, w.ws.id, "S1");
		await updateTask(w.ctx, agent, w.t.id, { title: "Uno" });
		w.ctx.advance(5_000);
		await updateTask(w.ctx, agent, w.t.id, { priority: "high" });
		const rows = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: "S1",
			userId: w.bob.id,
			tokenId: `tok-${w.bob.id}`,
			tokenName: "portátil",
			clientName: "Claude",
			changes: 2,
			undoneAt: null,
		});
		expect((rows[0]?.lastSeenAt ?? 0) - (rows[0]?.startedAt ?? 0)).toBe(5_000);
	});

	it("ignores changes with no session and the undo events themselves; newest session first", async () => {
		const w = await world();
		await updateTask(w.ctx, as(w.bob.id), w.t.id, { title: "Web" });
		const a = tokenActor(w.bob.id, w.ws.id, "A");
		await updateTask(w.ctx, a, w.t.id, { title: "A1" });
		w.ctx.advance(1_000);
		const b = tokenActor(w.bob.id, w.ws.id, "B");
		await createTask(w.ctx, b, { projectId: w.project.id, title: "B1" });
		const rows = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
		expect(rows.map((r) => r.id)).toEqual(["B", "A"]);
		await undoSession(w.ctx, as(w.bob.id), "A");
		const after = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
		expect(after.find((r) => r.id === "A")?.changes).toBe(1);
		expect(after.find((r) => r.id === "A")?.undoneAt).not.toBeNull();
		expect(after.find((r) => r.id === "B")?.undoneAt).toBeNull();
	});

	it("a person sees their own sessions, an admin sees all, a token sees its person's", async () => {
		const w = await world();
		await updateTask(w.ctx, tokenActor(w.bob.id, w.ws.id, "S-bob"), w.t.id, {
			title: "x",
		});
		await updateTask(w.ctx, tokenActor(w.ana.id, w.ws.id, "S-ana"), w.t.id, {
			title: "y",
		});
		expect(
			(await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id)).map((r) => r.id),
		).toEqual(["S-bob"]);
		expect(
			(await listAgentSessions(w.ctx, as(w.ana.id), w.ws.id))
				.map((r) => r.id)
				.sort(),
		).toEqual(["S-ana", "S-bob"]);
		const viaToken = await listAgentSessions(
			w.ctx,
			tokenActor(w.bob.id, w.ws.id, "S-bob"),
			w.ws.id,
		);
		expect(viaToken.map((r) => r.id)).toEqual(["S-bob"]);
	});

	it("a stranger to the workspace gets not_found", async () => {
		const w = await world();
		const stranger = await seedUser(w.ctx, { name: "Ajena" });
		const err = await rejection(
			listAgentSessions(w.ctx, as(stranger.id), w.ws.id),
		);
		expect(err?.code).toBe("not_found");
	});
});
