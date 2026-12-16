import { apiTokens, createTask, updateTasks } from "@ocicat/core";
import {
	AgentDTO,
	CreatedTokenDTO,
	type ProjectDetailDTO,
	type TaskDetailDTO,
	type TokenDTO,
	UnattributedAgentTokenDTO,
} from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { bearer } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string } };
const tokenBody = (ws: string) => ({
	workspaceId: ws,
	name: "Claude Code",
	scope: "write",
	projectIds: null,
	expiresInDays: 90,
});

async function withAgent() {
	const w = await bootWork();
	const made = await w.ana.post<AgentDTO>(`/workspaces/${w.ws.id}/agents`, {
		name: "Ada",
		avatarColor: "violet",
	});
	return { ...w, agent: made.body, made };
}

describe("agent routes", () => {
	it("POST creates an agent (201), GET lists it", async () => {
		const { ana, ws, agent, made } = await withAgent();
		expect(made.status).toBe(201);
		AgentDTO.parse(agent);
		expect(agent.name).toBe("Ada");
		const list = await ana.get<AgentDTO[]>(`/workspaces/${ws.slug}/agents`);
		expect(list.status).toBe(200);
		expect(list.body.map((a) => a.id)).toEqual([agent.id]);
	});

	it("only an admin manages agents: a member gets 403, a stranger 401", async () => {
		const { bea, t, ws, agent } = await withAgent();
		const c = bea.client;
		expect((await c.get(`/workspaces/${ws.id}/agents`)).status).toBe(403);
		expect(
			(await c.post(`/workspaces/${ws.id}/agents`, { name: "X" })).status,
		).toBe(403);
		expect((await c.patch(`/agents/${agent.id}`, { name: "Z" })).status).toBe(
			403,
		);
		expect((await c.post(`/agents/${agent.id}/disable`)).status).toBe(403);
		expect(
			(await c.post(`/agents/${agent.id}/tokens`, tokenBody(ws.id))).status,
		).toBe(403);
		expect((await t.client().get(`/workspaces/${ws.id}/agents`)).status).toBe(
			401,
		);
	});

	it("PATCH renames, disable and enable flip the state", async () => {
		const { ana, agent } = await withAgent();
		const renamed = await ana.patch<AgentDTO>(`/agents/${agent.id}`, {
			name: "Ada 2",
		});
		expect(renamed.status).toBe(200);
		expect(renamed.body.name).toBe("Ada 2");
		const off = await ana.post<AgentDTO>(`/agents/${agent.id}/disable`);
		expect(off.status).toBe(200);
		expect(off.body.disabled).toBe(true);
		const on = await ana.post<AgentDTO>(`/agents/${agent.id}/enable`);
		expect(on.status).toBe(200);
		expect(on.body.disabled).toBe(false);
		expect((await ana.patch("/agents/nope", { name: "x" })).status).toBe(404);
		expect((await ana.patch(`/agents/${agent.id}`, {})).status).toBe(422);
	});

	it("an agent token works as the agent, lists without the secret and is revocable", async () => {
		const { ana, t, ws, agent, open } = await withAgent();
		const made = await ana.post<CreatedTokenDTO>(
			`/agents/${agent.id}/tokens`,
			tokenBody(ws.id),
		);
		expect(made.status).toBe(201);
		CreatedTokenDTO.parse(made.body);
		const list = await ana.get<TokenDTO[]>(`/agents/${agent.id}/tokens`);
		expect(list.status).toBe(200);
		expect(list.body).toHaveLength(1);
		expect(list.text).not.toContain(made.body.token);

		const c = t.client({ origin: null });
		const task = await c.post<TaskDetailDTO>(
			"/tasks",
			{ projectId: open.id, title: "Made by Ada" },
			bearer(made.body.token),
		);
		expect(task.status).toBe(201);
		const events = await ana.get<{
			items: { type: string; event?: { actorId: string; via: string } }[];
		}>(`/tasks/${task.body.id}/activity`);
		const first = events.body.items.find((i) => i.type === "event");
		expect(first?.event?.actorId).toBe(agent.id);
		expect(first?.event?.via).toBe("api");

		expect(
			(await ana.delete(`/agents/${agent.id}/tokens/${made.body.id}`)).status,
		).toBe(204);
		expect((await c.get("/workspaces", bearer(made.body.token))).status).toBe(
			401,
		);
		expect((await ana.delete(`/agents/${agent.id}/tokens/nope`)).status).toBe(
			404,
		);
	});

	it("disabling the agent revokes its tokens at once", async () => {
		const { ana, t, ws, agent } = await withAgent();
		const made = await ana.post<CreatedTokenDTO>(
			`/agents/${agent.id}/tokens`,
			tokenBody(ws.id),
		);
		const c = t.client({ origin: null });
		expect((await c.get("/workspaces", bearer(made.body.token))).status).toBe(
			200,
		);
		await ana.post(`/agents/${agent.id}/disable`);
		expect((await c.get("/workspaces", bearer(made.body.token))).status).toBe(
			401,
		);
		const again = await ana.post<ErrorBody>(
			`/agents/${agent.id}/tokens`,
			tokenBody(ws.id),
		);
		expect(again.status).toBe(422);
	});

	it("PUT /agents/:id/webhook sets it (secret once), rotates and removes it", async () => {
		const { ana, agent } = await withAgent();
		const set = await ana.put<{
			webhook: { url: string } | null;
			secret: string | null;
		}>(`/agents/${agent.id}/webhook`, { url: "https://hooks.example.com/ada" });
		expect(set.status).toBe(200);
		expect(set.body.webhook?.url).toBe("https://hooks.example.com/ada");
		expect(set.body.secret).toMatch(/\S{16,}/);
		const same = await ana.put<{ secret: string | null }>(
			`/agents/${agent.id}/webhook`,
			{
				url: "https://hooks.example.com/ada",
			},
		);
		expect(same.body.secret).toBeNull();
		const rotated = await ana.put<{ secret: string | null }>(
			`/agents/${agent.id}/webhook`,
			{
				url: "https://hooks.example.com/ada",
				rotateSecret: true,
			},
		);
		expect(rotated.body.secret).not.toBeNull();
		expect(rotated.body.secret).not.toBe(set.body.secret);
		const gone = await ana.put<{ webhook: unknown }>(
			`/agents/${agent.id}/webhook`,
			{ url: null },
		);
		expect(gone.body.webhook).toBeNull();
		const bad = await ana.put(`/agents/${agent.id}/webhook`, {
			url: "ftp://x",
		});
		expect(bad.status).toBe(422);
	});

	it("PUT /agents/:id/webhook refuses at save time what delivery would refuse (final wave I4)", async () => {
		const { ana, agent } = await withAgent();
		const put = (body: unknown) =>
			ana.put<{
				error: {
					code: string;
					message: string;
					details: { field: string; reason: string };
				};
			}>(`/agents/${agent.id}/webhook`, body);
		const cases: [unknown, string][] = [
			[{ url: "http://10.0.0.5:8080/hook" }, "http"],
			[{ url: "https://10.0.0.5:8080/hook" }, "private"],
			// The default test resolver answers 10.0.0.7 for *.internal names.
			[{ url: "https://nas.internal/hook" }, "private"],
			[{ url: "https://169.254.169.254/latest" }, "blocked"],
			[
				{ url: "https://169.254.169.254/latest", allowPrivate: true },
				"blocked",
			],
			[{ url: "https://ocicat.test/api" }, "self"],
		];
		for (const [body, why] of cases) {
			const res = await put(body);
			expect(res.status, JSON.stringify(body)).toBe(422);
			expect(res.body.error.code).toBe("validation");
			expect(res.body.error.details).toMatchObject({
				field: "url",
				reason: why,
			});
			expect(res.body.error.message.length).toBeGreaterThan(10);
		}
		const port = await put({ url: "https://hooks.example.com:99999/x" });
		expect(port.status).toBe(422);
		// With the mark (Ana runs the installation) a private address saves.
		const ok = await put({
			url: "http://10.0.0.5:8080/hook",
			allowPrivate: true,
		});
		expect(ok.status).toBe(200);
	});

	it("N1: a workspace admin who does not run the installation gets one generic reason; the log keeps the detail", async () => {
		const { t, ws, agent, admin } = await withAgent();
		const wanda = await t.addMember({
			workspace: ws.id,
			inviterId: admin.userId,
			email: "wanda@example.com",
			role: "admin",
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const put = (body: unknown) =>
				wanda.client.put<{
					error: {
						code: string;
						message: string;
						details: { field: string; reason: string };
					};
				}>(`/agents/${agent.id}/webhook`, body);
			for (const [url, detail] of [
				["https://10.0.0.5:8080/hook", "private"],
				["https://nas.internal/hook", "private"],
				["https://169.254.169.254/latest", "blocked"],
			] as const) {
				const res = await put({ url });
				expect(res.status, url).toBe(422);
				expect(res.body.error).toEqual({
					code: "validation",
					message: "No se puede usar esa dirección",
					details: { field: "url", reason: "refused" },
				});
				const line = String(warn.mock.calls.at(-1)?.[0]);
				expect(line).toContain(agent.id);
				expect(line).toContain(detail);
				expect(line).not.toContain(new URL(url).hostname);
			}
			// What the person already knows is still said plainly.
			const http = await put({ url: "http://hooks.example.com/x" });
			expect(http.body.error.details.reason).toBe("http");
			const self = await put({ url: "https://ocicat.test/api" });
			expect(self.body.error.details.reason).toBe("self");
		} finally {
			warn.mockRestore();
		}
	});

	it("GET agent-tokens/unattributed lists the agents' live tokens with no recorded creator, for admins", async () => {
		const { ana, bea, t, ws, agent } = await withAgent();
		const path = `/workspaces/${ws.id}/agent-tokens/unattributed`;
		const made = await ana.post<CreatedTokenDTO>(
			`/agents/${agent.id}/tokens`,
			tokenBody(ws.id),
		);
		expect((await ana.get<unknown[]>(path)).body).toEqual([]);
		// As a token made with 1.0.0 would be.
		await t.ctx.db
			.update(apiTokens)
			.set({ createdBy: null })
			.where(eq(apiTokens.id, made.body.id));
		const list = await ana.get<unknown[]>(path);
		expect(list.status).toBe(200);
		const [only] = UnattributedAgentTokenDTO.array().parse(list.body);
		expect(only).toMatchObject({
			id: made.body.id,
			agentId: agent.id,
			agentName: "Ada",
		});
		expect(JSON.stringify(list.body)).not.toContain(made.body.token);
		expect((await bea.client.get(path)).status).toBe(403);
		expect((await t.client().get(path)).status).toBe(401);
		const res = await t
			.client({ origin: null })
			.request("GET", path, undefined, bearer(made.body.token));
		expect(res.status).toBe(403);
	});

	it("an agent token cannot manage agents (403 from the allow-list)", async () => {
		const { ana, t, ws, agent } = await withAgent();
		const made = await ana.post<CreatedTokenDTO>(
			`/agents/${agent.id}/tokens`,
			tokenBody(ws.id),
		);
		const c = t.client({ origin: null });
		for (const [m, p, b] of [
			["GET", `/workspaces/${ws.id}/agents`, undefined],
			["PATCH", `/agents/${agent.id}`, { name: "Me" }],
			["POST", `/agents/${agent.id}/disable`, undefined],
			["POST", `/agents/${agent.id}/tokens`, tokenBody(ws.id)],
			["PUT", `/agents/${agent.id}/webhook`, { url: null }],
		] as const) {
			const res = await c.request<ErrorBody>(m, p, b, bearer(made.body.token));
			expect({ m, p, status: res.status }).toEqual({ m, p, status: 403 });
		}
	});
});

describe("PATCH /projects/:id/agent-instructions", () => {
	it("sets the text agents get as context (204) and the project shows it", async () => {
		const { ana, ws, open } = await bootWork();
		const res = await ana.patch(`/projects/${open.id}/agent-instructions`, {
			agentInstructions: "Answer in English.",
		});
		expect(res.status).toBe(204);
		const project = await ana.get<
			ProjectDetailDTO & { agentInstructions?: string }
		>(`/workspaces/${ws.slug}/projects/OPN`);
		expect(project.body.agentInstructions).toBe("Answer in English.");
		expect(
			(await ana.patch(`/projects/${open.id}/agent-instructions`, {})).status,
		).toBe(422);
		expect(
			(
				await ana.patch(`/projects/${open.id}/agent-instructions`, {
					agentInstructions: "x".repeat(20_001),
				})
			).status,
		).toBe(422);
	});

	it("a token never edits them (managing a project is for people); an outsider sees 404", async () => {
		const { ana, bea, t, ws, open, secret } = await bootWork();
		const c = t.client({ origin: null });
		const mk = async (scope: "read" | "write") =>
			(
				await ana.post<CreatedTokenDTO>(`/workspaces/${ws.id}/tokens`, {
					name: scope,
					scope,
					projectIds: null,
					expiresInDays: null,
				})
			).body.token;
		const read = await mk("read");
		const write = await mk("write");
		const path = `/projects/${open.id}/agent-instructions`;
		const text = { agentInstructions: "Hello" };
		expect((await c.patch(path, text, bearer(read))).status).toBe(403);
		expect((await c.patch(path, text, bearer(write))).status).toBe(403);
		expect((await ana.patch(path, text)).status).toBe(204);
		expect(
			(
				await bea.client.patch(
					`/projects/${secret.id}/agent-instructions`,
					text,
				)
			).status,
		).toBe(404);
	});
});

describe("a system run in the agent session routes", () => {
	it("is not listed, and only a workspace admin with a session undoes it (a member: 404)", async () => {
		const { t, ana, bea, ws, admin, open } = await bootWork();
		const ids: string[] = [];
		for (const title of ["One", "Two"])
			ids.push(
				(await createTask(t.ctx, admin, { projectId: open.id, title })).id,
			);
		await updateTasks(
			t.ctx,
			{ kind: "system", clientName: "⚙ R", runId: "ext:job-1" },
			ids,
			{ priority: "high" },
		);
		const listed = await ana.get<{ id: string }[]>(
			`/workspaces/${ws.id}/agent-sessions`,
		);
		expect(listed.status).toBe(200);
		expect(listed.body.map((s) => s.id)).toEqual([]);
		const path = `/workspaces/${ws.id}/agent-sessions/${encodeURIComponent("ext:job-1")}/undo`;
		expect((await bea.client.post(path)).status).toBe(404);
		const undone = await ana.post<{ undone: number; skipped: unknown[] }>(path);
		expect(undone.status).toBe(200);
		expect(undone.body).toEqual({ undone: 2, skipped: [] });
	});
});
