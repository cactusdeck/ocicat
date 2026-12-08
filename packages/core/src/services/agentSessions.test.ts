import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { statuses, taskEvents } from "../db/schema";
import {
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listAgentSessions } from "./agentSessions";
import { searchTasks } from "./taskSearch";
import { createTask, updateTask } from "./tasks";
import { undoEvent, undoSession } from "./undo";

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
		name: over.name ?? "laptop",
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
		await updateTask(w.ctx, agent, w.t.id, { title: "One" });
		w.ctx.advance(5_000);
		await updateTask(w.ctx, agent, w.t.id, { priority: "high" });
		const rows = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: "S1",
			userId: w.bob.id,
			tokenId: `tok-${w.bob.id}`,
			tokenName: "laptop",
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

	it("counts what is still to undo (`pending`): less than `changes` after a partial undo", async () => {
		const w = await world();
		const agent = tokenActor(w.bob.id, w.ws.id, "S1");
		await updateTask(w.ctx, agent, w.t.id, { title: "One" });
		w.ctx.advance(1_000);
		await updateTask(w.ctx, agent, w.t.id, { priority: "high" });
		const before = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
		expect(before[0]).toMatchObject({ changes: 2, pending: 2 });
		const [first] = await w.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.kind, "priority"));
		await undoEvent(w.ctx, as(w.bob.id), first?.id ?? "");
		const after = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
		expect(after[0]).toMatchObject({ changes: 2, pending: 1, undoneAt: null });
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

	it("a token limited to one project does not list a session that touched another (nor mixed ones)", async () => {
		const w = await world();
		const { project: other } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "SEC",
		});
		const hiddenTask = await seedTask(w.ctx, {
			projectId: other.id,
			statusId:
				(
					await w.ctx.db
						.select()
						.from(statuses)
						.where(eq(statuses.projectId, other.id))
				)[0]?.id ?? "",
			title: "Hidden",
		});
		const full = tokenActor(w.ana.id, w.ws.id, "ONLY-SEC");
		await updateTask(w.ctx, full, hiddenTask.id, { title: "Secret" });
		const mixed = tokenActor(w.ana.id, w.ws.id, "MIXED");
		await updateTask(w.ctx, mixed, w.t.id, { title: "visible" });
		await updateTask(w.ctx, mixed, hiddenTask.id, { title: "hidden" });
		const open = tokenActor(w.ana.id, w.ws.id, "ONLY-PUL");
		await updateTask(w.ctx, open, w.t.id, { priority: "high" });
		const limited: Actor = {
			...open,
			token: {
				...(open as { token: object }).token,
				scope: "read",
				projectIds: [w.project.id],
			},
		} as Actor;
		const rows = await listAgentSessions(w.ctx, limited, w.ws.id);
		expect(rows.map((r) => r.id)).toEqual(["ONLY-PUL"]);
		expect(JSON.stringify(rows)).not.toContain("ONLY-SEC");
		expect(JSON.stringify(rows)).not.toContain("MIXED");
		const all = await listAgentSessions(w.ctx, as(w.ana.id), w.ws.id);
		expect(all.map((r) => r.id).sort()).toEqual([
			"MIXED",
			"ONLY-PUL",
			"ONLY-SEC",
		]);
	});

	it("a token that can read no project at all lists no session (empty readable set is closed, not open)", async () => {
		const w = await world();
		const agent = tokenActor(w.ana.id, w.ws.id, "S-ANY");
		await updateTask(w.ctx, agent, w.t.id, { title: "something" });
		const nothing: Actor = {
			...agent,
			token: {
				...(agent as { token: object }).token,
				scope: "read",
				projectIds: ["no-such-project"],
			},
		} as Actor;
		expect(await listAgentSessions(w.ctx, nothing, w.ws.id)).toEqual([]);
		// the same empty set is closed for search and counts too
		const found = await searchTasks(w.ctx, nothing, {
			workspaceId: w.ws.id,
			filter: { conditions: [] },
			sort: { field: "number", dir: "asc" },
			today: "2026-11-13",
			limit: 50,
		});
		expect(found.items).toEqual([]);
		expect(found.total).toBe(0);
	});

	describe("pending and the cap of undoSession are the same set", () => {
		type Seed = {
			kind: string;
			n: number;
			session?: string;
			tokenId?: string;
			taskId?: string;
		};
		const seedEvents = async (
			w: Awaited<ReturnType<typeof world>>,
			actorId: string,
			seeds: Seed[],
		) => {
			let i = 0;
			const rows = seeds.flatMap((sd) =>
				Array.from({ length: sd.n }, () => ({
					id: `x${String(++i).padStart(8, "0")}`,
					taskId: sd.taskId ?? w.t.id,
					actorId,
					via: "mcp",
					tokenId: sd.tokenId ?? `tok-${actorId}`,
					tokenName: "laptop",
					clientName: "Claude",
					agentSessionId: sd.session ?? "BIG",
					kind: sd.kind,
					data: "{}",
					createdAt: w.ctx.now() + i,
				})),
			);
			for (let k = 0; k < rows.length; k += 100)
				await w.ctx.db.insert(taskEvents).values(rows.slice(k, k + 100));
		};

		it("480 undoable plus 30 not undoable: pending is 480 and the undo is not refused", async () => {
			const w = await world();
			await seedEvents(w, w.bob.id, [
				{ kind: "priority", n: 480 },
				{ kind: "attachment_added", n: 30 },
			]);
			const [row] = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
			expect(row).toMatchObject({ pending: 480, changes: 510 });
			const done = await undoSession(
				w.ctx,
				tokenActor(w.bob.id, w.ws.id, "BIG"),
				"BIG",
			);
			expect(done.undone + done.skipped.length).toBeGreaterThanOrEqual(480);
		}, 60_000);

		it("501 undoable: pending is 501 and the undo is refused", async () => {
			const w = await world();
			await seedEvents(w, w.bob.id, [{ kind: "priority", n: 501 }]);
			const [row] = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
			expect(row?.pending).toBe(501);
			const e = await rejection(
				undoSession(w.ctx, tokenActor(w.bob.id, w.ws.id, "BIG"), "BIG"),
			);
			expect(e?.code).toBe("validation");
		}, 60_000);

		it("an event of the same session id made with another token, or in another workspace, is not counted", async () => {
			const w = await world();
			const other = await seedWorkspace(w.ctx, {
				name: "Other",
				slug: "other",
			});
			await seedMembership(w.ctx, { workspaceId: other.id, userId: w.bob.id });
			const { project: p2, statuses: sts } = await seedProject(w.ctx, {
				workspaceId: other.id,
				key: "OTR",
			});
			const t2 = await seedTask(w.ctx, {
				projectId: p2.id,
				statusId: sts[0]?.id ?? "",
				title: "In another space",
			});
			await seedEvents(w, w.bob.id, [
				{ kind: "priority", n: 3 },
				{ kind: "priority", n: 2, tokenId: "tok-other" },
				{ kind: "priority", n: 4, taskId: t2.id },
			]);
			const mine = tokenActor(w.bob.id, w.ws.id, "BIG");
			const [asToken] = await listAgentSessions(w.ctx, mine, w.ws.id);
			expect(asToken?.pending).toBe(3);
			const [asPerson] = await listAgentSessions(w.ctx, as(w.bob.id), w.ws.id);
			expect(asPerson?.pending).toBe(5);
		}, 60_000);
	});
});
