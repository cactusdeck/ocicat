import { listActivity } from "@cactusdeck/pulso-core";
import { describe, expect, it } from "vitest";
import { mintToken } from "../testing/bearer";
import { bootMcp, call } from "../testing/mcp";

describe("a read token", () => {
	it("announces only the read tools and cannot write", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const c = await r.connect(tok.token);
		const names = (await c.listTools()).tools.map((t) => t.name).sort();
		expect(names).toEqual(
			[
				"get_activity",
				"get_attachment",
				"get_context",
				"get_cycle",
				"get_issue",
				"list_inbox",
				"list_projects",
				"my_queue",
				"search_issues",
			].sort(),
		);
		const res = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "Should not happen" }],
		});
		expect(res.isError).toBe(true);
		const reader = await call(c, "search_issues", { project: "OPN" });
		expect(reader.data.total).toBe(0);
	});

	it("the same person's write token does write", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id, { scope: "write" });
		const c = await r.connect(tok.token);
		expect(
			(
				await call(c, "create_issue", {
					issues: [{ project: "OPN", title: "Sí" }],
				})
			).isError,
		).toBe(false);
	});
});

describe("a token limited to one project (Review Focus 1)", () => {
	async function limited() {
		const r = await bootMcp();
		await call(
			await r.connect((await mintToken(r.ana, r.ws.id)).token),
			"create_issue",
			{
				issues: [{ project: "OPN", title: "Visible" }],
			},
		);
		const tok = await mintToken(r.ana, r.ws.id, { projectIds: [r.open.id] });
		const c = await r.connect(tok.token);
		return { r, c };
	}
	const leaks = (text: string) => /SEC|Secret/.test(text);

	it("never sees the other project in search, get_issue, queue, list_projects or context", async () => {
		const { r, c } = await limited();
		expect(r.secretTask.ref).toBeDefined();
		const search = await call(c, "search_issues", { query: "Classified" });
		expect(search.data.total).toBe(0);
		const all = await call(c, "search_issues", {});
		expect(all.data.total).toBe(1);
		expect(leaks(JSON.stringify(all.data))).toBe(false);
		for (const [name, args] of [
			["get_issue", { issue: "SEC-1" }],
			["get_activity", { issue: "SEC-1" }],
			["get_context", { project: "SEC" }],
			["my_queue", { project: "SEC" }],
			["search_issues", { project: "SEC" }],
		] as const) {
			const res = await call(c, name, args);
			expect(res.isError, name).toBe(true);
			expect(res.text, name).not.toContain("Classified");
			expect(res.text, name).not.toContain("Secret");
		}
		const projects = await call(c, "list_projects", {});
		expect(
			(projects.data.projects as { key: string }[]).map((p) => p.key),
		).toEqual(["OPN"]);
		const overview = await call(c, "get_context", {});
		expect(leaks(JSON.stringify(overview.data))).toBe(false);
	});

	it("never changes or names the other project through a write tool", async () => {
		const { r, c } = await limited();
		const attempts: [string, Record<string, unknown>][] = [
			["create_issue", { issues: [{ project: "SEC", title: "X" }] }],
			["update_issue", { issue: "SEC-1", title: "Hackeada" }],
			[
				"bulk_update",
				{ issues: ["OPN-1", "SEC-1"], changes: { priority: "high" } },
			],
			["add_comment", { issue: "SEC-1", body: "hello" }],
			["link_issues", { issue: "OPN-1", target: "SEC-1", type: "relates" }],
			["claim_issue", { issue: "SEC-1" }],
			["release_issue", { issue: "SEC-1" }],
		];
		for (const [name, args] of attempts) {
			const res = await call(c, name, args);
			expect(res.isError, name).toBe(true);
			expect(res.text, name).not.toContain("Classified");
		}
		const events = await listActivity(
			r.t.ctx,
			r.admin,
			(await r.ana.get<{ id: string }>(`/workspaces/${r.ws.id}/tasks/SEC-1`))
				.body.id,
		);
		expect(JSON.stringify(events)).not.toContain("Hackeada");
		const sec = await call(
			await r.connect((await mintToken(r.ana, r.ws.id)).token),
			"get_issue",
			{ issue: "SEC-1" },
		);
		expect(sec.data.title).toBe("Classified");
		expect(sec.data.priority).toBeUndefined();
	});

	it("cannot undo an event of the other project", async () => {
		const { r, c } = await limited();
		const sec = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/SEC-1`,
		);
		const feed = await listActivity(r.t.ctx, r.admin, sec.body.id);
		const ev = feed.items.find((i) => i.type === "event");
		const id = ev?.type === "event" ? ev.event.id : "none";
		const res = await call(c, "undo", { eventId: id });
		expect(res.isError || res.data.undone === false).toBe(true);
	});

	it("an unknown project lists only the projects the token can read", async () => {
		const { c } = await limited();
		const res = await call(c, "create_issue", {
			issues: [{ project: "Nothing", title: "X" }],
		});
		expect(res.isError).toBe(true);
		expect(res.text).toContain("OPN");
		expect(res.text).not.toContain("SEC");
	});
});

describe("history", () => {
	it("a change made through MCP is shown as via mcp with the client's name and the token's name", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id, { name: "My agent" });
		const c = await r.connect(tok.token, { name: "Cursor" });
		await call(c, "create_issue", { issues: [{ project: "OPN", title: "T" }] });
		await call(c, "update_issue", { issue: "OPN-1", priority: "high" });
		const task = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/OPN-1`,
		);
		const feed = await listActivity(r.t.ctx, r.admin, task.body.id);
		const events = feed.items.flatMap((i) =>
			i.type === "event" ? [i.event] : [],
		);
		expect(events.length).toBeGreaterThan(1);
		for (const e of events) {
			expect(e.via).toBe("mcp");
			expect(e.clientName).toBe("Cursor");
			expect(e.tokenName).toBe("My agent");
		}
		expect(new Set(events.map((e) => e.agentSessionId)).size).toBe(1);
	});

	it("two sessions of the same token are two agent sessions", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const a = await r.connect(tok.token);
		const b = await r.connect(tok.token);
		const sa = await call(a, "get_context", {});
		const sb = await call(b, "get_context", {});
		expect(sa.data.session).not.toBe(sb.data.session);
	});
});
