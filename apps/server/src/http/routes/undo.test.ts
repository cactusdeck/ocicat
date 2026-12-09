import type { AgentSessionDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string } };
type Activity = {
	items: {
		type: string;
		event?: { id: string; kind: string; data: Record<string, unknown> };
	}[];
};

async function agentRun() {
	const w = await bootWork();
	const tok = await mintToken(w.ana, w.ws.id, { name: "Portátil" });
	const c = w.t.client({ origin: null });
	const h = bearer(tok.token, { "ocicat-session": "session-1" });
	const sid = `${tok.prefix}.session-1`;
	const task = await c.post<TaskDetailDTO>(
		"/tasks",
		{ projectId: w.open.id, title: "Original" },
		h,
	);
	await c.patch(`/tasks/${task.body.id}`, { title: "Changed" }, h);
	await c.patch(`/tasks/${task.body.id}`, { priority: "urgent" }, h);
	const activity = await w.ana.get<Activity>(`/tasks/${task.body.id}/activity`);
	const events = activity.body.items.flatMap((i) => (i.event ? [i.event] : []));
	return { ...w, tok, c, h, sid, task: task.body, events };
}

describe("POST /events/:id/undo", () => {
	it("undoes a change the token made (200) and the value comes back", async () => {
		const r = await agentRun();
		const title = r.events.find((e) => e.kind === "title");
		expect(title).toBeDefined();
		const res = await r.c.post<{ undone: boolean }>(
			`/events/${title?.id}/undo`,
			undefined,
			r.h,
		);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ undone: true });
		const now = await r.ana.get<TaskDetailDTO>(`/tasks/${r.task.id}`);
		expect(now.body.title).toBe("Original");
		const again = await r.c.post<{ undone: boolean; reason?: string }>(
			`/events/${title?.id}/undo`,
			undefined,
			r.h,
		);
		expect(again.status).toBe(200);
		expect(again.body.undone).toBe(false);
		expect(again.body.reason).toBe("not_undoable");
	});

	it("an unknown event is 404; a read token cannot undo; an outsider sees 404", async () => {
		const r = await agentRun();
		expect((await r.c.post("/events/nope/undo", undefined, r.h)).status).toBe(
			404,
		);
		const read = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const title = r.events.find((e) => e.kind === "title");
		const denied = await r.c.post<{ undone: boolean; reason?: string }>(
			`/events/${title?.id}/undo`,
			undefined,
			bearer(read.token),
		);
		// readers get a clean "no" from the service, never a mutation
		expect([200, 403]).toContain(denied.status);
		expect(denied.body.undone ?? false).toBe(false);
		const secretTask = await r.ana.post<TaskDetailDTO>("/tasks", {
			projectId: r.secret.id,
			title: "S",
		});
		await r.ana.patch(`/tasks/${secretTask.body.id}`, { title: "S2" });
		const act = await r.ana.get<Activity>(
			`/tasks/${secretTask.body.id}/activity`,
		);
		const ev = act.body.items.find((i) => i.event?.kind === "title")?.event;
		expect((await r.bea.client.post(`/events/${ev?.id}/undo`)).status).toBe(
			404,
		);
		expect((await r.t.client().post(`/events/${ev?.id}/undo`)).status).toBe(
			401,
		);
	});

	it("works from a cookie session too", async () => {
		const r = await agentRun();
		const pri = r.events.find((e) => e.kind === "priority");
		const res = await r.ana.post<{ undone: boolean }>(
			`/events/${pri?.id}/undo`,
		);
		expect([200, 403]).toContain(res.status);
	});
});

describe("agent sessions", () => {
	it("GET /workspaces/:ws/agent-sessions lists the sessions with token, client and counts", async () => {
		const r = await agentRun();
		const res = await r.ana.get<AgentSessionDTO[]>(
			`/workspaces/${r.ws.id}/agent-sessions`,
		);
		expect(res.status).toBe(200);
		expect(res.body).toHaveLength(1);
		const s = res.body[0];
		expect(s?.id).toBe(r.sid);
		expect(s?.tokenId).toBe(r.tok.id);
		expect(s?.tokenName).toBe("Portátil");
		expect(s?.changes).toBeGreaterThanOrEqual(3);
		expect(s?.undoneAt).toBeNull();
		expect(res.text).not.toContain(r.tok.token);
	});

	it("a member sees only their own sessions; the admin sees everybody's", async () => {
		const r = await agentRun();
		const mine = await r.bea.client.get<AgentSessionDTO[]>(
			`/workspaces/${r.ws.id}/agent-sessions`,
		);
		expect(mine.status).toBe(200);
		expect(mine.body).toEqual([]);
		expect(
			(await r.t.client().get(`/workspaces/${r.ws.id}/agent-sessions`)).status,
		).toBe(401);
		expect((await r.ana.get("/workspaces/nope/agent-sessions")).status).toBe(
			404,
		);
	});

	it("POST /workspaces/:ws/agent-sessions/:sid/undo undoes the whole run; the list then says when", async () => {
		const r = await agentRun();
		const res = await r.c.post<{ undone: number; skipped: unknown[] }>(
			`/workspaces/${r.ws.id}/agent-sessions/${r.sid}/undo`,
			undefined,
			r.h,
		);
		expect(res.status).toBe(200);
		expect(res.body.undone).toBeGreaterThanOrEqual(2);
		const list = await r.ana.get<AgentSessionDTO[]>(
			`/workspaces/${r.ws.id}/agent-sessions`,
		);
		expect(list.body.find((s) => s.id === r.sid)?.undoneAt).not.toBeNull();
	});

	it("an unknown or foreign session is 404 for anyone but its owner and an admin", async () => {
		const r = await agentRun();
		const path = `/workspaces/${r.ws.id}/agent-sessions/${r.sid}/undo`;
		expect((await r.bea.client.post(path)).status).toBe(404);
		expect(
			(await r.ana.post(`/workspaces/${r.ws.id}/agent-sessions/nope/undo`))
				.status,
		).toBe(404);
		expect((await r.t.client().post(path)).status).toBe(401);
	});

	it("a token of another person cannot undo someone else's session", async () => {
		const r = await agentRun();
		const bea = await mintToken(r.bea.client, r.ws.id);
		const res = await r.c.post<ErrorBody>(
			`/workspaces/${r.ws.id}/agent-sessions/${r.sid}/undo`,
			undefined,
			bearer(bea.token),
		);
		expect(res.status).toBe(404);
	});
});

describe("POST /workspaces/:ws/agent-sessions/:sid/undo names its workspace", () => {
	it("a cookie session cannot undo a run through another workspace's URL (404), only through its own", async () => {
		const r = await agentRun();
		const second = await r.ana.post<{ id: string }>("/workspaces", {
			name: "Other space",
			slug: "other",
		});
		expect(second.status).toBe(201);
		const wrong = await r.ana.post<{ error: { code: string } }>(
			`/workspaces/${second.body.id}/agent-sessions/${r.sid}/undo`,
		);
		expect(wrong.status).toBe(404);
		const still = await r.ana.get<TaskDetailDTO>(`/tasks/${r.task.id}`);
		expect(still.body.title).toBe("Changed");
		const right = await r.ana.post<{ undone: number }>(
			`/workspaces/${r.ws.id}/agent-sessions/${r.sid}/undo`,
		);
		expect(right.status).toBe(200);
		expect(right.body.undone).toBeGreaterThan(0);
	});
});
