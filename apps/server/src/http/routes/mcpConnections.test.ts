import { createWorkspace } from "@cactusdeck/pulso-core";
import type { AgentDTO, CreatedTokenDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootMcp, call } from "../../testing/mcp";

type Sessions = {
	sessions: {
		id: string;
		clientName: string | null;
		startedAt: number;
		lastCallAt: number | null;
		tools: string[];
	}[];
};

describe("GET /workspaces/:ws/mcp-connections (Test connection)", () => {
	it("shows the person's recent MCP sessions with client name and tools used", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const client = await r.connect(tok.token, { name: "Claude Code" });
		const empty = await r.ana.get<Sessions>(
			`/workspaces/${r.ws.id}/mcp-connections`,
		);
		expect(empty.status).toBe(200);
		expect(empty.body.sessions).toHaveLength(1);
		expect(empty.body.sessions[0]).toMatchObject({
			clientName: "Claude Code",
			lastCallAt: null,
			tools: [],
		});
		await call(client, "list_projects");
		await call(client, "get_context", {});
		const res = await r.ana.get<Sessions>(
			`/workspaces/${r.ws.id}/mcp-connections`,
		);
		const s = res.body.sessions[0];
		expect(s?.tools).toEqual(["list_projects", "get_context"]);
		expect(s?.lastCallAt).not.toBeNull();
		expect(s?.id).toMatch(/^[A-Za-z0-9]{8}\.mcp-/);
		// Only the owner sees them; slug works like in every route.
		const bea = await r.bea.client.get<Sessions>(
			`/workspaces/${r.ws.slug}/mcp-connections`,
		);
		expect(bea.status).toBe(200);
		expect(bea.body.sessions).toEqual([]);
		const slug = await r.ana.get<Sessions>(
			`/workspaces/${r.ws.slug}/mcp-connections`,
		);
		expect(slug.body.sessions).toHaveLength(1);
	});

	it("needs the browser session: no cookie, a token, or a stranger to the workspace get nothing", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const url = `/workspaces/${r.ws.id}/mcp-connections`;
		expect((await r.t.client().get(url)).status).toBe(401);
		const viaToken = await r.t
			.client({ origin: null })
			.get(url, bearer(tok.token));
		expect(viaToken.status).not.toBe(200);
		expect((await r.ana.get("/workspaces/nope/mcp-connections")).status).toBe(
			404,
		);
	});

	it("announces to that person (and nobody else) that something changed, with no content", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		r.t.ctx.published.length = 0;
		const client = await r.connect(tok.token, { name: "Claude Code" });
		await call(client, "list_projects");
		const items = r.t.ctx.published.filter((i) => i.event.type === "mcp");
		expect(items.length).toBeGreaterThan(0);
		for (const item of items) {
			expect(item.to).toBe(r.admin.userId);
			expect(item.event).toEqual({
				type: "mcp",
				workspaceId: r.ws.id,
				at: expect.any(Number),
			});
		}
		expect(JSON.stringify(items)).not.toContain("Claude Code");
	});
});

describe('GET /agents/:id/mcp-connections (an admin\'s "Probar conexión" for an agent)', () => {
	async function withAgentSession() {
		const r = await bootMcp();
		const made = await r.ana.post<AgentDTO>(`/workspaces/${r.ws.id}/agents`, {
			name: "Ada",
		});
		const agent = made.body;
		const tok = await r.ana.post<CreatedTokenDTO>(
			`/agents/${agent.id}/tokens`,
			{
				workspaceId: r.ws.id,
				name: "CI",
				scope: "write",
				projectIds: null,
				expiresInDays: null,
			},
		);
		const client = await r.connect(tok.body.token, { name: "Claude Code" });
		return { r, agent, tok: tok.body, client };
	}

	it("an admin sees the agent's recent sessions, and not their own", async () => {
		const { r, agent, client } = await withAgentSession();
		await call(client, "list_projects");
		const res = await r.ana.get<Sessions>(
			`/agents/${agent.id}/mcp-connections`,
		);
		expect(res.status).toBe(200);
		expect(res.body.sessions).toHaveLength(1);
		expect(res.body.sessions[0]).toMatchObject({
			clientName: "Claude Code",
			tools: ["list_projects"],
		});
		// The session id starts with the token's prefix: an admin has no use for it (final wave M12).
		expect(res.body.sessions[0]).not.toHaveProperty("id");
		// The person route is per signed-in person: the admin has none of their own.
		const own = await r.ana.get<Sessions>(
			`/workspaces/${r.ws.id}/mcp-connections`,
		);
		expect(own.body.sessions).toEqual([]);
	});

	it("a member gets 403, no cookie 401, an unknown agent 404", async () => {
		const { r, agent } = await withAgentSession();
		const url = `/agents/${agent.id}/mcp-connections`;
		expect((await r.bea.client.get(url)).status).toBe(403);
		expect((await r.t.client().get(url)).status).toBe(401);
		expect((await r.ana.get("/agents/nope/mcp-connections")).status).toBe(404);
	});

	it("someone from another workspace gets 404", async () => {
		const { r, agent } = await withAgentSession();
		const other = await createWorkspace(r.t.ctx, r.admin, { name: "Other" });
		const stranger = await r.t.addMember({
			workspace: other.id,
			inviterId: r.admin.userId,
			email: "zoe@example.com",
			role: "admin",
		});
		const res = await stranger.client.get(
			`/agents/${agent.id}/mcp-connections`,
		);
		expect(res.status).toBe(404);
	});

	it("a token never reaches it, not even the agent's own", async () => {
		const { r, agent, tok } = await withAgentSession();
		const url = `/agents/${agent.id}/mcp-connections`;
		const viaAgent = await r.t
			.client({ origin: null })
			.get(url, bearer(tok.token));
		expect(viaAgent.status).toBe(403);
		const mine = await mintToken(r.ana, r.ws.id);
		const viaAdmin = await r.t
			.client({ origin: null })
			.get(url, bearer(mine.token));
		expect(viaAdmin.status).toBe(403);
	});
});
