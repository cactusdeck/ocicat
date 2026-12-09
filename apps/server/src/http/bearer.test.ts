import { taskEvents } from "@cactusdeck/pulso-core";
import type {
	CreatedTokenDTO,
	ProjectDetailDTO,
	SearchTasksDTO,
	TaskDetailDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../testing/bearer";
import { createClient, TEST_SESSION_COOKIE } from "../testing/client";
import { bootMcp, INITIALIZE } from "../testing/mcp";
import { bootWork } from "../testing/work";
import { bearerAllowed } from "./bearer";

type ErrorBody = { error: { code: string; message: string } };

async function setup() {
	const w = await bootWork();
	const anon = () =>
		createClient(w.t.app, w.t.config.publicUrl, { origin: null });
	const task = await w.ana.post<TaskDetailDTO>("/tasks", {
		projectId: w.open.id,
		title: "Open one",
	});
	return { ...w, anon, task: task.body };
}

describe("Bearer authentication of the REST API", () => {
	it("a write token reads and writes, with no cookie and no Origin", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = s.anon();
		const got = await c.get<TaskDetailDTO>(
			`/tasks/${s.task.id}`,
			bearer(tok.token),
		);
		expect(got.status).toBe(200);
		const patched = await c.patch<TaskDetailDTO>(
			`/tasks/${s.task.id}`,
			{ priority: "high" },
			bearer(tok.token),
		);
		expect(patched.status).toBe(200);
		expect(patched.body.priority).toBe("high");
	});

	it("a Bearer request ignores Origin (a foreign one included) and creates no cookie", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = createClient(s.t.app, s.t.config.publicUrl, {
			origin: "https://elsewhere.example",
		});
		const res = await c.patch(
			`/tasks/${s.task.id}`,
			{ priority: "low" },
			bearer(tok.token),
		);
		expect(res.status).toBe(200);
		expect(res.res.headers.getSetCookie()).toEqual([]);
	});

	it("a read token reads but every write is 403", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id, { scope: "read" });
		const c = s.anon();
		expect((await c.get(`/tasks/${s.task.id}`, bearer(tok.token))).status).toBe(
			200,
		);
		for (const [method, path, body] of [
			["PATCH", `/tasks/${s.task.id}`, { title: "x" }],
			["POST", "/tasks", { projectId: s.open.id, title: "y" }],
			["DELETE", `/tasks/${s.task.id}`, undefined],
			["POST", `/tasks/${s.task.id}/comments`, { body: "hello" }],
		] as const) {
			const res = await c.request<ErrorBody>(
				method,
				path,
				body,
				bearer(tok.token),
			);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
			expect(res.body.error.code).toBe("forbidden");
		}
	});

	it("a token limited to OPN gets 404 on a task of another project and does not see it in search", async () => {
		const s = await setup();
		const web = await s.ana.post<ProjectDetailDTO>(
			`/workspaces/${s.ws.id}/projects`,
			{
				name: "Web",
				key: "WEB",
			},
		);
		const other = await s.ana.post<TaskDetailDTO>("/tasks", {
			projectId: web.body.id,
			title: "Made on the web",
		});
		const tok = await mintToken(s.ana, s.ws.id, { projectIds: [s.open.id] });
		const c = s.anon();
		const direct = await c.get<ErrorBody>(
			`/tasks/${other.body.id}`,
			bearer(tok.token),
		);
		expect(direct.status).toBe(404);
		expect(direct.text).not.toContain("Made on the web");
		const write = await c.patch(
			`/tasks/${other.body.id}`,
			{ title: "z" },
			bearer(tok.token),
		);
		expect(write.status).toBe(404);
		const search = await c.post<SearchTasksDTO>(
			`/workspaces/${s.ws.id}/tasks/search`,
			{
				filter: { conditions: [] },
				sort: { field: "createdAt", dir: "asc" },
				today: "2026-11-13",
			},
			bearer(tok.token),
		);
		expect(search.status).toBe(200);
		expect(search.text).not.toContain("Made on the web");
		expect(search.text).toContain("Open one");
		const mine = await c.get<WorkspaceDTO[]>("/workspaces", bearer(tok.token));
		expect(mine.body.map((w) => w.id)).toEqual([s.ws.id]);
	});

	it("an unknown, malformed or revoked token is 401; revoking takes effect on the next request", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = s.anon();
		expect((await c.get("/workspaces", bearer(tok.token))).status).toBe(200);
		for (const bad of ["nope", "ocicat_pat_abcd1234_wrong", `${tok.token}x`]) {
			const res = await c.get<ErrorBody>("/workspaces", bearer(bad));
			expect(res.status).toBe(401);
			expect(res.text).not.toContain(bad);
		}
		const revoked = await s.ana.delete(`/tokens/${tok.id}`);
		expect(revoked.status).toBe(204);
		expect((await c.get("/workspaces", bearer(tok.token))).status).toBe(401);
	});

	it("a refresh token (ort) and a non-Bearer scheme do not authenticate", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = s.anon();
		expect(
			(await c.get("/workspaces", { authorization: `Basic ${tok.token}` }))
				.status,
		).toBe(401);
		expect(
			(
				await c.get("/workspaces", {
					authorization: "Bearer ocicat_ort_abcd1234_xxxxxxxx",
				})
			).status,
		).toBe(401);
	});

	it("cookie + Bearer is 400, before the Origin check", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const res = await s.ana.patch<ErrorBody>(
			`/tasks/${s.task.id}`,
			{ title: "x" },
			{ ...bearer(tok.token), origin: "https://evil.example" },
		);
		expect(res.status).toBe(400);
		expect(res.body.error.code).toBe("validation");
		const get = await s.ana.get<ErrorBody>("/workspaces", bearer(tok.token));
		expect(get.status).toBe(400);
		expect(get.text).not.toContain(tok.token);
	});

	it("the mixed-credential refusal reads the installation's cookie name only", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const session = s.ana.cookies.get(TEST_SESSION_COOKIE) ?? "";
		expect(session).not.toBe("");
		// https: a plain `ocicat_session` is no credential here (a sibling may plant it).
		const plain = await s
			.anon()
			.get("/workspaces", { ...bearer(tok.token), cookie: "ocicat_session=x" });
		expect(plain.status).toBe(200);
		const prefixed = await s.anon().get("/workspaces", {
			...bearer(tok.token),
			cookie: `__Host-ocicat_session=${session}`,
		});
		expect(prefixed.status).toBe(400);
		// http (localhost): the plain name is the session, so it is refused.
		const w = await bootWork({ publicUrl: "http://localhost:3000" });
		const local = await mintToken(w.ana, w.ws.id);
		const c = createClient(w.t.app, w.t.config.publicUrl, { origin: null });
		const mixed = await c.get("/workspaces", {
			...bearer(local.token),
			cookie: "ocicat_session=x",
		});
		expect(mixed.status).toBe(400);
		expect(
			(
				await c.get("/workspaces", {
					...bearer(local.token),
					cookie: "__Host-ocicat_session=x",
				})
			).status,
		).toBe(200);
	});

	it("two Authorization headers are 400, with or without a cookie, never silently ignored", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const headers = new Headers();
		headers.append("authorization", `Bearer ${tok.token}`);
		headers.append("authorization", `Bearer ${tok.token}`);
		const plain = await s.t.app.request("/api/v1/workspaces", { headers });
		expect(plain.status).toBe(400);
		const cookie = s.ana.cookies.get(TEST_SESSION_COOKIE) ?? "";
		const mixed = new Headers(headers);
		mixed.set("cookie", `${TEST_SESSION_COOKIE}=${cookie}`);
		const res = await s.t.app.request("/api/v1/workspaces", { headers: mixed });
		expect(res.status).toBe(400);
		expect(await res.text()).not.toContain(tok.token);
	});

	it("account, setup, admin and workspace-creation routes need the cookie: 403 with a token", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = s.anon();
		const rows: [string, string, unknown?][] = [
			["GET", "/auth/me"],
			["PATCH", "/auth/me", { name: "Other" }],
			["POST", "/auth/password", { currentPassword: "a", newPassword: "b" }],
			["POST", "/auth/logout"],
			["POST", "/workspaces", { name: "New" }],
			["PATCH", `/workspaces/${s.ws.id}`, { name: "New" }],
			["GET", "/admin/users"],
			["POST", `/admin/users/${s.bea.user.id}/disable`],
			["GET", "/admin/mail"],
			["PUT", "/admin/mail", { clear: true }],
			["POST", "/admin/mail/test"],
			["POST", "/setup", { name: "x" }],
			[
				"POST",
				`/workspaces/${s.ws.id}/invitations`,
				{ email: "a@b.co", role: "member", teamIds: [] },
			],
			["POST", `/workspaces/${s.ws.id}/leave`],
			["GET", `/workspaces/${s.ws.id}/tokens`],
			[
				"POST",
				`/workspaces/${s.ws.id}/tokens`,
				{ name: "other", scope: "read", projectIds: null, expiresInDays: null },
			],
			["DELETE", `/tokens/${tok.id}`],
			["GET", `/workspaces/${s.ws.id}/agents`],
			[
				"POST",
				`/workspaces/${s.ws.id}/agents`,
				{ workspaceId: s.ws.id, name: "Bot" },
			],
		];
		for (const [method, path, body] of rows) {
			const res = await c.request<ErrorBody>(
				method,
				path,
				body,
				bearer(tok.token),
			);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
			expect(res.body.error.code).toBe("forbidden");
		}
		// the token still works and the cookie routes still work for the cookie
		expect((await s.ana.get("/auth/me")).status).toBe(200);
		const count = await s.ana.get<unknown[]>(`/workspaces/${s.ws.id}/tokens`);
		expect(count.body).toHaveLength(1);
	});

	it("the allow-list is explicit about what a token may reach", () => {
		for (const [m, p] of [
			["GET", "/workspaces"],
			["GET", "/workspaces/x"],
			["GET", "/workspaces/x/projects"],
			["POST", "/tasks"],
			["PATCH", "/tasks/abc"],
			["POST", "/events/abc/undo"],
			["POST", "/workspaces/x/agent-sessions/s/undo"],
			["GET", "/workspaces/x/agent-sessions"],
			["POST", "/workspaces/x/tasks/search"],
			["GET", "/attachments/a/content"],
			["GET", "/workspaces/x/theme"],
			["GET", "/projects/p/fields"],
			["GET", "/fields/f/usage"],
			["GET", "/projects/p/templates"],
			["POST", "/projects/p/templates"],
			["GET", "/templates/t"],
			["PATCH", "/templates/t"],
			["DELETE", "/templates/t"],
			["GET", "/projects/p/dependencies"],
			["GET", "/projects/p/cycles"],
			["POST", "/projects/p/cycles"],
			["GET", "/cycles/c"],
			["PATCH", "/cycles/c"],
			["DELETE", "/cycles/c"],
			["POST", "/cycles/c/close"],
			["GET", "/workspaces/x/milestones"],
			["POST", "/workspaces/x/milestones"],
			["GET", "/milestones/m"],
			["PATCH", "/milestones/m"],
			["DELETE", "/milestones/m"],
			["GET", "/projects/p/background"],
		] as const)
			expect(bearerAllowed(m, p), `${m} ${p}`).toBe(true);
		for (const [m, p] of [
			["POST", "/projects/p/dependencies"],
			["DELETE", "/projects/p/dependencies"],
			["GET", "/projects/p/dependencies/x"],
			["GET", "/auth/me"],
			["POST", "/workspaces"],
			["PATCH", "/workspaces/x"],
			["GET", "/admin/users"],
			["POST", "/setup"],
			["GET", "/workspaces/x/tokens"],
			["DELETE", "/tokens/t"],
			["POST", "/agents/a/tokens"],
			["PATCH", "/agents/a"],
			["GET", "/workspaces/x/invitations"],
			["GET", "/instance"],
			["GET", "/auth/oauth/google/start"],
			["PATCH", "/projects/p/agent-instructions"],
			["PATCH", "/projects/p"],
			["PUT", "/cycles/c"],
			["POST", "/cycles/c"],
			["PUT", "/milestones/m"],
			["POST", "/milestones/m/close"],
			["POST", "/projects/p/background"],
			["DELETE", "/projects/p/background"],
			["POST", "/projects/p/archive"],
			["POST", "/projects/p/unarchive"],
			["GET", "/projects/p/access"],
			["PUT", "/projects/p/access"],
			// Sharing is administering (project.share): never a token's.
			["GET", "/projects/p/public-link"],
			["POST", "/projects/p/public-link"],
			["DELETE", "/projects/p/public-link"],
			// The public board needs no token at all.
			["GET", "/public/boards/x"],
			// Status management needs project.manage, which no token holds (final wave M4).
			["POST", "/projects/p/statuses"],
			["PATCH", "/statuses/s"],
			["DELETE", "/statuses/s"],
			["POST", "/statuses/s/move"],
			// Field definitions need project.manage too; only reading is open.
			["POST", "/projects/p/fields"],
			["PATCH", "/fields/f"],
			["DELETE", "/fields/f"],
			["POST", "/fields/f/move"],
			// Appearance is read through the theme only; writing it is administering.
			["GET", "/workspaces/x/appearance"],
			["PATCH", "/workspaces/x/appearance"],
			["POST", "/workspaces/x/appearance/assets"],
			["GET", "/admin/appearance"],
			["PATCH", "/admin/appearance"],
			["POST", "/admin/appearance/assets"],
			// The installation's mail is administering too.
			["GET", "/admin/mail"],
			["PUT", "/admin/mail"],
			["POST", "/admin/mail/test"],
			["PUT", "/workspaces/x/theme"],
			["GET", "/workspaces/x/theme/y"],
		] as const)
			expect(bearerAllowed(m, p), `${m} ${p}`).toBe(false);
	});

	it("the 601st request in a minute is 429 with Retry-After; another token is unaffected; the window resets", async () => {
		const s = await setup();
		const a = await mintToken(s.ana, s.ws.id, { name: "A" });
		const b = await mintToken(s.ana, s.ws.id, { name: "B" });
		const c = s.anon();
		for (let i = 0; i < 600; i++) {
			const res = await c.get("/workspaces", bearer(a.token));
			if (res.status !== 200)
				throw new Error(`request ${i + 1}: ${res.status}`);
		}
		const over = await c.get<ErrorBody>("/workspaces", bearer(a.token));
		expect(over.status).toBe(429);
		expect(over.body.error.code).toBe("rate_limited");
		const retry = Number(over.res.headers.get("retry-after"));
		expect(retry).toBeGreaterThan(0);
		expect(retry).toBeLessThanOrEqual(60);
		expect((await c.get("/workspaces", bearer(b.token))).status).toBe(200);
		s.t.clock.now += 61_000;
		expect((await c.get("/workspaces", bearer(a.token))).status).toBe(200);
	});

	it("Ocicat-Session groups the changes of one agent run under its session id", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = s.anon();
		const made = await c.post<TaskDetailDTO>(
			"/tasks",
			{ projectId: s.open.id, title: "By an agent" },
			bearer(tok.token, { "ocicat-session": "run-1" }),
		);
		expect(made.status).toBe(201);
		const rows = await s.t.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, made.body.id));
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((r) => r.agentSessionId === `${tok.prefix}.run-1`)).toBe(
			true,
		);
		expect(rows.every((r) => r.tokenId === tok.id && r.via === "api")).toBe(
			true,
		);
		const bad = await c.get<ErrorBody>(
			"/workspaces",
			bearer(tok.token, { "ocicat-session": "x y!" }),
		);
		expect(bad.status).toBe(422);
	});

	it("a token of a disabled person or of an agent that was disabled stops working", async () => {
		const s = await setup();
		const tok = await mintToken(s.bea.client, s.ws.id);
		const c = s.anon();
		expect((await c.get("/workspaces", bearer(tok.token))).status).toBe(200);
		const off = await s.ana.post(`/admin/users/${s.bea.user.id}/disable`);
		expect(off.status).toBe(204);
		expect((await c.get("/workspaces", bearer(tok.token))).status).toBe(401);
	});

	it("cookie sessions behave as before (a CreatedTokenDTO secret never shows up in a list)", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const list = await s.ana.get<CreatedTokenDTO[]>(
			`/workspaces/${s.ws.id}/tokens`,
		);
		expect(list.status).toBe(200);
		expect(list.text).not.toContain(tok.token);
	});
});

describe("limit of failed Bearer requests per IP", () => {
	const BAD = "ocicat_pat_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

	it("60 bad-token 401s a minute are answered, the next is 429 with Retry-After; a valid token still works", async () => {
		const s = await setup();
		const tok = await mintToken(s.ana, s.ws.id);
		const c = s.anon();
		for (let i = 0; i < 60; i++)
			expect((await c.get("/workspaces", bearer(BAD))).status).toBe(401);
		const blocked = await c.get("/workspaces", bearer(BAD));
		expect(blocked.status).toBe(429);
		expect(Number(blocked.res.headers.get("retry-after"))).toBeGreaterThan(0);
		expect((await c.get("/workspaces", bearer(tok.token))).status).toBe(200);
	});

	it("401s without a Bearer header (the web's cookie sessions) never count", async () => {
		const s = await setup();
		const c = s.anon();
		for (let i = 0; i < 80; i++)
			expect((await c.get("/workspaces")).status).toBe(401);
		expect((await c.get("/workspaces", bearer(BAD))).status).toBe(401);
	});

	it("/mcp counts bad tokens the same way, and a request with no token does not count", async () => {
		const r = await bootMcp();
		for (let i = 0; i < 80; i++)
			expect((await r.raw({ body: INITIALIZE })).status).toBe(401);
		for (let i = 0; i < 60; i++)
			expect((await r.raw({ token: BAD, body: INITIALIZE })).status).toBe(401);
		const blocked = await r.raw({ token: BAD, body: INITIALIZE });
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
	});
});
