import { describe, expect, it, vi } from "vitest";
import { mintToken } from "../testing/bearer";
import { TEST_SESSION_COOKIE } from "../testing/client";
import { bootMcp, call, INITIALIZE } from "../testing/mcp";

const METADATA =
	'Bearer resource_metadata="https://ocicat.test/.well-known/oauth-protected-resource/mcp"';

describe("/mcp authentication", () => {
	it("answers 401 with WWW-Authenticate that points to the OAuth metadata when there is no token", async () => {
		const r = await bootMcp();
		const res = await r.raw({ body: INITIALIZE });
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate")).toBe(METADATA);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe("unauthenticated");
		// GET and DELETE are guarded the same way.
		expect((await r.raw({ method: "GET" })).status).toBe(401);
		expect((await r.raw({ method: "DELETE" })).status).toBe(401);
	});

	it("answers 401 for unknown, refresh and revoked tokens, never echoing them", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		for (const bad of [
			"nope",
			"ocicat_pat_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
			"ocicat_ort_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
		]) {
			const res = await r.raw({ token: bad, body: INITIALIZE });
			expect(res.status).toBe(401);
			expect(res.headers.get("www-authenticate")).toContain(METADATA);
			expect(await res.text()).not.toContain(bad);
		}
		await r.ana.delete(`/tokens/${tok.id}`);
		expect((await r.raw({ token: tok.token, body: INITIALIZE })).status).toBe(
			401,
		);
	});

	it("refuses 400 a request with a cookie and a Bearer token", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const res = await r.raw({
			token: tok.token,
			body: INITIALIZE,
			headers: {
				cookie: `${TEST_SESSION_COOKIE}=${r.ana.cookies.get(TEST_SESSION_COOKIE)}`,
			},
		});
		expect(res.status).toBe(400);
	});

	it("refuses only the installation's session cookie with a Bearer: on https a plain one is no credential", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const plain = await r.raw({
			token: tok.token,
			body: INITIALIZE,
			headers: { cookie: "ocicat_session=x" },
		});
		expect(plain.status).toBe(200);
		const prefixed = await r.raw({
			token: tok.token,
			body: INITIALIZE,
			headers: { cookie: "__Host-ocicat_session=x" },
		});
		expect(prefixed.status).toBe(400);
		const local = await bootMcp({ publicUrl: "http://localhost:3000" });
		const own = await mintToken(local.ana, local.ws.id);
		const mixed = await local.raw({
			token: own.token,
			body: INITIALIZE,
			headers: { cookie: "ocicat_session=x" },
		});
		expect(mixed.status).toBe(400);
	});

	it("a session is closed to every other token (404) even with the right id", async () => {
		const r = await bootMcp();
		const a = await mintToken(r.ana, r.ws.id);
		const b = await mintToken(r.bea.client, r.ws.id);
		const init = await r.raw({ token: a.token, body: INITIALIZE });
		expect(init.status).toBe(200);
		const sid = init.headers.get("mcp-session-id") ?? "";
		expect(sid).not.toBe("");
		const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
		expect(
			(await r.raw({ token: b.token, sessionId: sid, body: ping })).status,
		).toBe(404);
		expect(
			(await r.raw({ token: a.token, sessionId: sid, body: ping })).status,
		).toBe(200);
	});

	it("needs initialize first: 400 without a session id, 404 for an unknown one", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
		expect((await r.raw({ token: tok.token, body: ping })).status).toBe(400);
		expect((await r.raw({ token: tok.token, method: "GET" })).status).toBe(400);
		expect(
			(await r.raw({ token: tok.token, sessionId: "nope", body: ping })).status,
		).toBe(404);
	});

	it("rejects a body over the limit with 413", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const res = await fetch(r.mcpUrl, {
			method: "POST",
			headers: {
				authorization: `Bearer ${tok.token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ ...INITIALIZE, pad: "x".repeat(2 * 1024 * 1024) }),
		});
		expect(res.status).toBe(413);
	});
});

describe("MCP sessions", () => {
	it("an initialized session is one agent session: the id and the client name reach the history", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token, { name: "Claude Desktop" });
		const created = await call(c, "create_issue", {
			issues: [{ project: "OPN", title: "From MCP" }],
		});
		expect(created.isError).toBe(false);
		const ref = (created.data.created as { ref: string }[])[0]?.ref;
		const task = await r.ana.get<{ id: string }>(
			`/workspaces/${r.ws.id}/tasks/${ref}`,
		);
		const feed = await r.ana.get<{
			items: { type: string; event?: Record<string, unknown> }[];
		}>(`/tasks/${task.body.id}/activity`);
		const ev = feed.body.items.find((i) => i.type === "event")?.event;
		expect(ev?.via).toBe("mcp");
		expect(ev?.clientName).toBe("Claude Desktop");
		const session = String(ev?.agentSessionId);
		// namespaced by the token prefix, like Ocicat-Session
		expect(session.startsWith(`${tok.prefix}.`)).toBe(true);
		// ... and reported by get_context so the agent can undo the whole session
		const ctxInfo = await call(c, "get_context", {});
		expect(ctxInfo.data.session).toBe(session);
	});

	it("DELETE ends the session", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const init = await r.raw({ token: tok.token, body: INITIALIZE });
		const sid = init.headers.get("mcp-session-id") ?? "";
		expect(r.t.mcp.size()).toBe(1);
		const del = await r.raw({
			token: tok.token,
			method: "DELETE",
			sessionId: sid,
		});
		expect(del.status).toBe(200);
		expect(r.t.mcp.size()).toBe(0);
		const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
		expect(
			(await r.raw({ token: tok.token, sessionId: sid, body: ping })).status,
		).toBe(404);
	});

	it("the 11th session of a token closes the oldest: at most 10 per token", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const first = await r.raw({ token: tok.token, body: INITIALIZE });
		const firstId = first.headers.get("mcp-session-id") ?? "";
		for (let i = 0; i < 10; i++) {
			r.t.ctx.advance(10);
			expect((await r.raw({ token: tok.token, body: INITIALIZE })).status).toBe(
				200,
			);
		}
		expect(r.t.mcp.size()).toBe(10);
		const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
		expect(
			(await r.raw({ token: tok.token, sessionId: firstId, body: ping }))
				.status,
		).toBe(404);
	});

	it("closes a session idle for 30 minutes, keeps a busy one", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const idle = await r.raw({ token: tok.token, body: INITIALIZE });
		const idleId = idle.headers.get("mcp-session-id") ?? "";
		const busy = await r.raw({ token: tok.token, body: INITIALIZE });
		const busyId = busy.headers.get("mcp-session-id") ?? "";
		const ping = { jsonrpc: "2.0", id: 2, method: "ping" };
		r.t.ctx.advance(20 * 60_000);
		await r.raw({ token: tok.token, sessionId: busyId, body: ping });
		r.t.ctx.advance(11 * 60_000);
		await r.t.mcp.sweep();
		expect(r.t.mcp.size()).toBe(1);
		expect(
			(await r.raw({ token: tok.token, sessionId: idleId, body: ping })).status,
		).toBe(404);
		expect(
			(await r.raw({ token: tok.token, sessionId: busyId, body: ping })).status,
		).toBe(200);
	});

	it("revoking the token closes its sessions: the next call is 401 and a sweep drops the rest", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const other = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		const keep = await r.connect(other.token);
		expect(r.t.mcp.size()).toBe(2);
		await r.ana.delete(`/tokens/${tok.id}`);
		await r.t.mcp.sweep();
		expect(r.t.mcp.size()).toBe(1);
		await expect(call(c, "get_context", {})).rejects.toThrow();
		expect((await call(keep, "get_context", {})).isError).toBe(false);
	});

	it("a call made with a token that was revoked is refused before it reaches a tool", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const init = await r.raw({ token: tok.token, body: INITIALIZE });
		const sid = init.headers.get("mcp-session-id") ?? "";
		await r.ana.delete(`/tokens/${tok.id}`);
		const res = await r.raw({
			token: tok.token,
			sessionId: sid,
			body: { jsonrpc: "2.0", id: 3, method: "tools/list" },
		});
		expect(res.status).toBe(401);
		expect(r.t.mcp.size()).toBe(0);
	});

	it("stop() closes every session and refuses new ones (shutdown before server.close)", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		await r.connect(tok.token);
		await r.connect(tok.token);
		await r.t.mcp.stop();
		expect(r.t.mcp.size()).toBe(0);
		expect((await r.raw({ token: tok.token, body: INITIALIZE })).status).toBe(
			503,
		);
	});

	it("never writes a token to the log", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const spies = (["log", "warn", "error", "info"] as const).map((m) =>
			vi.spyOn(console, m).mockImplementation(() => {}),
		);
		await r.raw({
			token: "ocicat_pat_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
			body: INITIALIZE,
		});
		const c = await r.connect(tok.token);
		await call(c, "get_issue", { issue: "NOPE-1" });
		const seen = JSON.stringify([
			...spies.flatMap((s) => s.mock.calls),
			r.t.ctx.warnings,
		]);
		for (const s of spies) s.mockRestore();
		expect(seen).not.toContain(tok.token);
		expect(seen).not.toContain("xxxxxxxxxxxxxxxx");
	});
});

describe("refusals before a tool runs", () => {
	it("a read token's write is refused in its owner's language, headline and body alike", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id, { scope: "read" });
		const c = await r.connect(tok.token);
		const args = { issues: [{ project: "OPN", title: "x" }] };
		const es = await call(c, "create_issue", args);
		expect(es.isError).toBe(true);
		expect(es.text).toBe(
			"Sin permiso: Tu token es de solo lectura y esta herramienta modifica datos.",
		);
		const { updateProfile } = await import("@ocicat/core");
		await updateProfile(r.t.ctx, r.admin, { locale: "en" });
		const en = await call(c, "create_issue", args);
		expect(en.isError).toBe(true);
		expect(en.text).toBe(
			"Not allowed: Your token is read-only and this tool changes data.",
		);
	});
});

describe("tool-call limit", () => {
	it("allows 60 calls a minute per session; the 61st is an error that says when to retry", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const c = await r.connect(tok.token);
		const other = await r.connect(tok.token);
		for (let i = 0; i < 60; i++)
			expect((await call(c, "list_projects", {})).isError).toBe(false);
		const slow = await call(c, "list_projects", {});
		expect(slow.isError).toBe(true);
		expect(slow.text).toMatch(/\d+/);
		expect(slow.text.toLowerCase()).toMatch(/retry|reintenta/);
		// another session of the same token has its own count
		expect((await call(other, "list_projects", {})).isError).toBe(false);
		r.t.ctx.advance(61_000);
		expect((await call(c, "list_projects", {})).isError).toBe(false);
	});

	it("a token's sessions share 120 calls a minute: a new session does not start a new count", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const other = await mintToken(r.ana, r.ws.id);
		for (let s = 0; s < 2; s++) {
			const c = await r.connect(tok.token);
			for (let i = 0; i < 60; i++)
				expect((await call(c, "list_projects", {})).isError).toBe(false);
		}
		const fresh = await r.connect(tok.token);
		const over = await call(fresh, "list_projects", {});
		expect(over.isError).toBe(true);
		expect(over.text.toLowerCase()).toMatch(/retry|reintenta/);
		// Another token has its own count.
		const c2 = await r.connect(other.token);
		expect((await call(c2, "list_projects", {})).isError).toBe(false);
		r.t.ctx.advance(61_000);
		expect((await call(fresh, "list_projects", {})).isError).toBe(false);
	});
});
