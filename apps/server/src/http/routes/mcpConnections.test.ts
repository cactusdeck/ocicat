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

describe("GET /workspaces/:ws/mcp-connections (Probar conexión)", () => {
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
