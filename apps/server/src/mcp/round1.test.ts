import {
	createComment,
	updateTask,
	updateWorkspace,
	users,
} from "@cactusdeck/pulso-core";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mintToken } from "../testing/bearer";
import { bootMcp, call, INITIALIZE } from "../testing/mcp";

const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("C1: tools/list_changed only when the tool set changes", () => {
	it("0 notifications over 5 calls and a tools/list, exactly 1 when the setting flips", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		let seen = 0;
		c.setNotificationHandler(ToolListChangedNotificationSchema, () => {
			seen++;
		});
		await sleep(150); // the client opens its GET stream after `initialized`
		for (let i = 0; i < 5; i++) await call(c, "list_projects", {});
		await c.listTools();
		await sleep(150);
		expect(seen).toBe(0);
		await updateWorkspace(r.t.ctx, r.admin, r.ws.id, { mcpAllowDelete: true });
		await call(c, "list_projects", {});
		await call(c, "list_projects", {});
		await sleep(150);
		expect(seen).toBe(1);
	});
});

describe("I1: a failed authentication never closes sessions", () => {
	it("the right prefix with a wrong secret is 401 and the real session keeps working", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		const forged = `ocicat_pat_${tok.prefix}_${"A".repeat(32)}`;
		const res = await r.raw({ token: forged, body: INITIALIZE });
		expect(res.status).toBe(401);
		expect(r.t.mcp.size()).toBe(1);
		expect((await call(c, "get_context", {})).isError).toBe(false);
	});
});

describe("M1: a read token calling a write tool", () => {
	it("gets the localized permission error while the tool stays hidden", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const c = await r.connect(tok.token);
		expect((await c.listTools()).tools.map((t) => t.name)).not.toContain(
			"create_issue",
		);
		const es = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "x" }],
		});
		expect(es.isError).toBe(true);
		expect(es.text).toContain("Sin permiso");
		expect(es.text).not.toContain("disabled");
		const { updateProfile } = await import("@cactusdeck/pulso-core");
		await updateProfile(r.t.ctx, r.admin, { locale: "en" });
		const en = await call(c, "undo", { eventId: "x" });
		expect(en.text).toContain("Not allowed");
	});
});

describe("M2: 600 requests a minute per token on /mcp", () => {
	it("answers 429 with Retry-After", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const init = await r.raw({ token: tok.token, body: INITIALIZE });
		const sid = init.headers.get("mcp-session-id") ?? "";
		for (let i = 0; i < 598; i++) r.t.limits.token.hit(tok.id);
		expect(
			(await r.raw({ token: tok.token, sessionId: sid, body: ping })).status,
		).toBe(200);
		const over = await r.raw({ token: tok.token, sessionId: sid, body: ping });
		expect(over.status).toBe(429);
		expect(over.headers.get("retry-after")).not.toBeNull();
	});
});

describe("M3: no CORS on /mcp", () => {
	it("sends no Access-Control headers", async () => {
		const r = await bootMcp();
		const res = await fetch(r.mcpUrl, {
			method: "OPTIONS",
			headers: {
				origin: "https://x.test",
				"access-control-request-method": "POST",
			},
		});
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
		const tok = await mintToken(r.ana, r.ws.id);
		const post = await r.raw({
			token: tok.token,
			body: INITIALIZE,
			headers: { origin: "https://x.test" },
		});
		expect(post.headers.get("access-control-allow-origin")).toBeNull();
	});
});

describe("M4: a session dies with its token's validity", () => {
	async function opened() {
		const r = await bootMcp();
		const tok = await mintToken(r.bea.client, r.ws.id, { expiresInDays: 7 });
		const init = await r.raw({ token: tok.token, body: INITIALIZE });
		const sid = init.headers.get("mcp-session-id") ?? "";
		expect(r.t.mcp.size()).toBe(1);
		return { r, tok, sid };
	}
	const after = async (
		r: Awaited<ReturnType<typeof bootMcp>>,
		tok: { token: string },
		sid: string,
	) => {
		const res = await r.raw({ token: tok.token, sessionId: sid, body: ping });
		expect(res.status).toBe(401);
		expect(r.t.mcp.size()).toBe(0);
	};

	it("disabled person", async () => {
		const { r, tok, sid } = await opened();
		await r.t.ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, r.bea.user.id));
		await after(r, tok, sid);
	});
	it("removed member", async () => {
		const { r, tok, sid } = await opened();
		const { removeMember } = await import("@cactusdeck/pulso-core");
		await removeMember(r.t.ctx, r.admin, r.ws.id, r.bea.user.id);
		await after(r, tok, sid);
	});
	it("expired token", async () => {
		const { r, tok, sid } = await opened();
		r.t.ctx.advance(8 * 24 * 3600_000);
		await after(r, tok, sid);
	});
});

describe("prompts", () => {
	it("lists plan-cycle, triage and standup and renders them with an optional project", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		expect((await c.listPrompts()).prompts.map((p) => p.name).sort()).toEqual([
			"plan-cycle",
			"standup",
			"triage",
		]);
		const t = await c.getPrompt({
			name: "triage",
			arguments: { project: "OPN" },
		});
		const text = JSON.stringify(t.messages);
		expect(text).toContain("project OPN");
		expect(text).toContain("get_context");
		const s = await c.getPrompt({ name: "standup" });
		expect(JSON.stringify(s.messages)).toContain("my_queue");
		const p = await c.getPrompt({
			name: "plan-cycle",
			arguments: { project: "OPN" },
		});
		const first = p.messages[0]?.content as { text: string };
		const plan = first.text;
		expect(plan).toContain("project OPN");
		for (const name of [
			"get_context",
			"get_cycle",
			"search_issues",
			"bulk_update",
		])
			expect(plan).toContain(name);
		expect(plan).toContain('cycle "backlog"');
		// The candidates come in the backlog's own order, the one the team keeps by hand.
		expect(plan).toContain('sort "rank"');
		expect(plan).toContain('cycle "next"');
	});
});

describe("M6: the last 10 comments come from their own query and are clipped", () => {
	it("returns 10 comments although 100+ later events exist, each clipped at 2000", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "T0" }],
		});
		const t = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/OPN-1`,
		);
		for (let i = 1; i <= 11; i++)
			await createComment(r.t.ctx, r.admin, t.body.id, {
				body: i === 11 ? "z".repeat(3000) : `c${i}`,
			});
		for (let i = 0; i < 105; i++)
			await updateTask(r.t.ctx, r.admin, t.body.id, { title: `T${i + 1}` });
		const full = await call(c, "get_issue", { issue: "OPN-1", detail: "full" });
		const comments = full.data.comments as { body: string }[];
		expect(comments).toHaveLength(10);
		expect(comments[0]?.body).toBe("c2");
		expect(comments[9]?.body.startsWith("z".repeat(2000))).toBe(true);
		expect(comments[9]?.body).not.toContain("z".repeat(2001));
	});
});

describe("M7: the agent session id is independent of the MCP session id", () => {
	it("does not contain any part of Mcp-Session-Id", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const init = await r.raw({ token: tok.token, body: INITIALIZE });
		const sid = init.headers.get("mcp-session-id") ?? "";
		await r.raw({
			token: tok.token,
			sessionId: sid,
			body: { jsonrpc: "2.0", method: "notifications/initialized" },
		});
		const res = await r.raw({
			token: tok.token,
			sessionId: sid,
			body: {
				jsonrpc: "2.0",
				id: 5,
				method: "tools/call",
				params: { name: "get_context", arguments: {} },
			},
		});
		const rpc = (await res.json()) as {
			result: { content: { text: string }[] };
		};
		const session = String(
			(JSON.parse(rpc.result.content[0]?.text ?? "{}") as { session: string })
				.session,
		);
		expect(session.startsWith(`${tok.prefix}.mcp-`)).toBe(true);
		expect(session).not.toContain(sid.slice(0, 8));
	});
});
