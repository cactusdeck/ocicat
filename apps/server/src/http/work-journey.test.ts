import {
	ActivityPageDTO,
	AgentDTO,
	AgentSessionDTO,
	CommentDTO,
	CreatedTokenDTO,
	NotificationPageDTO,
	ProjectDetailDTO,
	SearchTasksDTO,
	TaskCountsDTO,
	TaskDetailDTO,
	TaskPageDTO,
	TaskSummaryDTO,
	ThemeDTO,
	ViewDTO,
} from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { bearer } from "../testing/bearer";
import { bootWork } from "../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

/** What the real server sends must satisfy the schema the web checks it against. */
const conforms = <T>(schema: { parse: (v: unknown) => T }, body: unknown): T =>
	schema.parse(body);

describe("move with keepStatus", () => {
	it("places a task next to one of another status without changing its status, and refuses a status next to it", async () => {
		const { ana, ws } = await bootWork();
		const created = await ana.post<ProjectDetailDTO>(
			`/workspaces/${ws.id}/projects`,
			{ name: "Platform", key: "PUL" },
		);
		const [todo, doing] = created.body.statuses;
		const mk = (title: string, statusId?: string) =>
			ana.post<TaskDetailDTO>("/tasks", {
				projectId: created.body.id,
				title,
				...(statusId ? { statusId } : {}),
			});
		const a = await mk("A", todo?.id);
		const b = await mk("B", doing?.id);
		await mk("C", todo?.id);
		const moved = await ana.post<TaskSummaryDTO>(`/tasks/${a.body.id}/move`, {
			keepStatus: true,
			afterTaskId: b.body.id,
		});
		expect(moved.status).toBe(200);
		expect(moved.body.statusId).toBe(todo?.id);
		const order = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			{
				projectId: created.body.id,
				filter: { conditions: [] },
				sort: { field: "rank", dir: "asc" },
				today: "2026-01-01",
				limit: 10,
			},
		);
		expect(order.body.items.map((i) => i.title)).toEqual(["B", "A", "C"]);
		const bad = await ana.post<ErrorBody>(`/tasks/${a.body.id}/move`, {
			keepStatus: true,
			statusId: doing?.id,
			afterTaskId: b.body.id,
		});
		expect(bad.status).toBe(422);
	});
});

describe("work journey", () => {
	it("project -> task -> edit -> move -> comment -> activity -> delete -> restore", async () => {
		const { ana, ws } = await bootWork();
		const created = await ana.post<ProjectDetailDTO>(
			`/workspaces/${ws.id}/projects`,
			{ name: "Platform", key: "PUL" },
		);
		expect(created.status).toBe(201);
		conforms(ProjectDetailDTO, created.body);

		const project = await ana.get<ProjectDetailDTO>(
			`/workspaces/${ws.slug}/projects/PUL`,
		);
		expect(project.status).toBe(200);
		conforms(ProjectDetailDTO, project.body);
		expect(project.body.statuses).toHaveLength(5);

		const [todo, doing] = project.body.statuses;
		const made = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: project.body.id,
			title: "First",
		});
		expect(made.status).toBe(201);
		conforms(TaskDetailDTO, made.body);
		expect(made.body.ref).toBe("PUL-1");

		const byRef = await ana.get<TaskDetailDTO>(
			`/workspaces/${ws.slug}/tasks/PUL-1`,
		);
		expect(byRef.status).toBe(200);
		conforms(TaskDetailDTO, byRef.body);
		expect(byRef.body.id).toBe(made.body.id);
		const byId = await ana.get<TaskDetailDTO>(`/tasks/${made.body.id}`);
		expect(byId.body.ref).toBe("PUL-1");

		const patched = await ana.patch<TaskDetailDTO>(`/tasks/${made.body.id}`, {
			priority: "high",
		});
		expect(patched.status).toBe(200);
		conforms(TaskDetailDTO, patched.body);
		expect(patched.body.priority).toBe("high");

		const moved = await ana.post<TaskSummaryDTO>(
			`/tasks/${made.body.id}/move`,
			{ statusId: doing?.id, afterTaskId: null },
		);
		expect(moved.status).toBe(200);
		conforms(TaskSummaryDTO, moved.body);
		expect(moved.body.statusId).toBe(doing?.id);
		expect(todo?.id).not.toBe(doing?.id);

		const comment = await ana.post<CommentDTO>(
			`/tasks/${made.body.id}/comments`,
			{ body: "Going well" },
		);
		expect(comment.status).toBe(201);
		conforms(CommentDTO, comment.body);

		const activity = await ana.get<ActivityPageDTO>(
			`/tasks/${made.body.id}/activity`,
		);
		expect(activity.status).toBe(200);
		conforms(ActivityPageDTO, activity.body);
		const kinds = activity.body.items.map((i) =>
			i.type === "comment" ? "comment" : i.event.kind,
		);
		expect(kinds).toEqual(
			expect.arrayContaining(["comment", "priority", "status", "created"]),
		);

		const del = await ana.delete(`/tasks/${made.body.id}`);
		expect(del.status).toBe(204);
		const gone = await ana.get<ErrorBody>(`/workspaces/${ws.slug}/tasks/PUL-1`);
		expect(gone.status).toBe(404);
		const back = await ana.post<TaskDetailDTO>(
			`/tasks/${made.body.id}/restore`,
		);
		expect(back.status).toBe(200);
		conforms(TaskDetailDTO, back.body);
		expect(back.body.id).toBe(made.body.id);
	});

	it("a guest with a grant reads and comments but cannot create; without a grant everything is 404", async () => {
		const { t, ana, gus, ws, open, secret } = await bootWork();
		const task = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "Visible",
		});
		// No grant yet: 404 everywhere, never 403.
		const blind = await gus.client.get<ErrorBody>(
			`/workspaces/${ws.slug}/tasks/OPN-1`,
		);
		expect(blind.status).toBe(404);
		const blindCreate = await gus.client.post<ErrorBody>("/tasks", {
			projectId: open.id,
			title: "x",
		});
		expect(blindCreate.status).toBe(404);

		const grant = await ana.put(`/projects/${open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [gus.user.id],
		});
		expect(grant.status).toBe(200);

		const read = await gus.client.get<TaskDetailDTO>(
			`/workspaces/${ws.slug}/tasks/OPN-1`,
		);
		expect(read.status).toBe(200);
		conforms(TaskDetailDTO, read.body);
		const comment = await gus.client.post<CommentDTO>(
			`/tasks/${task.body.id}/comments`,
			{ body: "Hello" },
		);
		expect(comment.status).toBe(201);
		const create = await gus.client.post<ErrorBody>("/tasks", {
			projectId: open.id,
			title: "x",
		});
		expect(create.status).toBe(403);
		// The restricted project stays invisible.
		const other = await gus.client.get<ErrorBody>(
			`/projects/${secret.id}/tasks`,
		);
		expect(other.status).toBe(404);
		expect(t.ctx).toBeDefined();
	});

	it("the theme a member paints follows the workspace accent and conforms to ThemeDTO", async () => {
		const { ana, bea, ws } = await bootWork();
		const before = await bea.client.get<ThemeDTO>(`/workspaces/${ws.id}/theme`);
		expect(before.status).toBe(200);
		conforms(ThemeDTO, before.body);
		const saved = await ana.patch<{ theme: ThemeDTO }>(
			`/workspaces/${ws.id}/appearance`,
			{ accent: "#aa3355" },
		);
		expect(saved.status).toBe(200);
		conforms(ThemeDTO, saved.body.theme);
		const after = await bea.client.get<ThemeDTO>(`/workspaces/${ws.id}/theme`);
		expect(after.body.accent).toBe("#aa3355");
		expect(after.body.version).toBe(before.body.version + 1);
	});

	it("an outsider guessing a reference gets 404", async () => {
		const { bea, ws } = await bootWork();
		const res = await bea.client.get<ErrorBody>(
			`/workspaces/${ws.slug}/tasks/SEC-1`,
		);
		expect(res.status).toBe(404);
		expect(res.text).not.toContain("Classified");
	});

	it("rejects bad values with 422 and details", async () => {
		const { ana, open } = await bootWork();
		const made = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "T",
		});

		const bad = await ana.patch<ErrorBody>(`/tasks/${made.body.id}`, {
			priority: "very-high",
		});
		expect(bad.status).toBe(422);
		expect(bad.body.error.details?.field).toBe("priority");

		const foreign = await ana.post<ErrorBody>("/tasks", {
			projectId: open.id,
			title: "x",
			statusId: "not-from-this-project",
		});
		expect(foreign.status).toBe(422);
		expect(foreign.body.error.details?.valid).toHaveLength(5);

		const big = await ana.get<ErrorBody>(
			`/projects/${open.id}/tasks?limit=1000`,
		);
		expect(big.status).toBe(422);
		const cursor = await ana.get<ErrorBody>(
			`/projects/${open.id}/tasks?cursor=zzz`,
		);
		expect(cursor.status).toBe(422);
		const actBig = await ana.get<ErrorBody>(
			`/tasks/${made.body.id}/activity?limit=101`,
		);
		expect(actBig.status).toBe(422);
		const actCursor = await ana.get<ErrorBody>(
			`/tasks/${made.body.id}/activity?cursor=zzz`,
		);
		expect(actCursor.status).toBe(422);
		const actType = await ana.get<ErrorBody>(
			`/tasks/${made.body.id}/activity?type=bogus`,
		);
		expect(actType.status).toBe(422);
		const onlyComments = await ana.get<ActivityPageDTO>(
			`/tasks/${made.body.id}/activity?type=comment`,
		);
		expect(onlyComments.status).toBe(200);
		expect(onlyComments.body.items.every((i) => i.type === "comment")).toBe(
			true,
		);
	});

	it("reactions: %2B1 works and an unknown reaction is 422 with the valid list", async () => {
		const { ana, open } = await bootWork();
		const made = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "T",
		});
		const comment = await ana.post<CommentDTO>(
			`/tasks/${made.body.id}/comments`,
			{ body: "c" },
		);
		const on = await ana.put<CommentDTO>(
			`/comments/${comment.body.id}/reactions/%2B1`,
		);
		expect(on.status).toBe(200);
		conforms(CommentDTO, on.body);
		expect(on.body.reactions[0]?.reaction).toBe("+1");
		const off = await ana.delete<CommentDTO>(
			`/comments/${comment.body.id}/reactions/%2B1`,
		);
		expect(off.status).toBe(200);
		conforms(CommentDTO, off.body);
		expect(off.body.reactions).toHaveLength(0);
		const bad = await ana.put<ErrorBody>(
			`/comments/${comment.body.id}/reactions/pizza`,
		);
		expect(bad.status).toBe(422);
		expect(bad.body.error.details?.field).toBe("reaction");
		expect(bad.body.error.details?.valid).toContain("+1");
	});

	it("task list items carry no description", async () => {
		const { ana, open } = await bootWork();
		await ana.post("/tasks", {
			projectId: open.id,
			title: "T",
			description: "Long one",
		});
		const page = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks`);
		expect(page.status).toBe(200);
		conforms(TaskPageDTO, page.body);
		expect(page.body.items).toHaveLength(1);
		expect(page.body.items[0]).not.toHaveProperty("description");
	});

	it("my overdue tasks -> counts by status -> save the view -> share it -> another member opens it", async () => {
		const { ana, admin, bea, ws, open } = await bootWork();
		const mine = [admin.userId];
		for (const [title, dueDate, assigneeIds] of [
			["My overdue", "2026-11-01", mine],
			["My upcoming", "2026-12-24", mine],
			["Nobody's overdue", "2026-11-02", []],
		] as const) {
			const r = await ana.post("/tasks", {
				projectId: open.id,
				title,
				dueDate,
				assigneeIds,
			});
			expect(r.status).toBe(201);
		}
		const filter = {
			conditions: [
				{ field: "assignee", op: "is", values: ["me"] },
				{ field: "due", op: "is", values: ["overdue"] },
			],
		};
		const found = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.slug}/tasks/search`,
			{
				filter,
				sort: { field: "dueDate", dir: "asc" },
				today: "2026-11-13",
			},
		);
		expect(found.status).toBe(200);
		conforms(SearchTasksDTO, found.body);
		expect(found.body.items.map((i) => i.title)).toEqual(["My overdue"]);
		expect(found.body.total).toBe(1);

		const counts = await ana.post<TaskCountsDTO>(
			`/workspaces/${ws.slug}/tasks/counts`,
			{ filter, today: "2026-11-13", groupBy: "status", projectId: open.id },
		);
		expect(counts.status).toBe(200);
		conforms(TaskCountsDTO, counts.body);
		expect(counts.body.total).toBe(1);
		expect(counts.body.groups.reduce((n, g) => n + g.count, 0)).toBe(1);

		const config = {
			layout: "list",
			filter,
			sort: { field: "dueDate", dir: "asc" },
			groupBy: "status",
		};
		const saved = await ana.post<ViewDTO>(`/workspaces/${ws.slug}/views`, {
			projectId: open.id,
			name: "Mis vencidas",
			shared: false,
			config,
		});
		expect(saved.status).toBe(201);
		conforms(ViewDTO, saved.body);
		const hidden = await bea.client.get<ViewDTO[]>(
			`/workspaces/${ws.id}/views?projectId=${open.id}`,
		);
		expect(hidden.body).toEqual([]);

		const shared = await ana.patch<ViewDTO>(`/views/${saved.body.id}`, {
			shared: true,
		});
		expect(shared.status).toBe(200);
		conforms(ViewDTO, shared.body);
		const seen = await bea.client.get<ViewDTO[]>(
			`/workspaces/${ws.id}/views?projectId=${open.id}`,
		);
		expect(seen.status).toBe(200);
		seen.body.forEach((v) => {
			conforms(ViewDTO, v);
		});
		expect(seen.body).toHaveLength(1);
		expect(seen.body[0]?.mine).toBe(false);
		expect(seen.body[0]?.config).toEqual(config);

		// "me" means the caller: Bea opens the same view and gets her own (empty) answer.
		const bea1 = await bea.client.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			{
				filter: seen.body[0]?.config.filter,
				sort: seen.body[0]?.config.sort,
				today: "2026-11-13",
			},
		);
		conforms(SearchTasksDTO, bea1.body);
		expect(bea1.body.total).toBe(0);
	});

	it("assigned -> the inbox shows it and counts it -> read -> the number goes down", async () => {
		const { ana, bea, ws, open } = await bootWork();
		for (const title of ["One more", "Another"]) {
			const r = await ana.post("/tasks", {
				projectId: open.id,
				title,
				assigneeIds: [bea.user.id],
			});
			expect(r.status).toBe(201);
		}
		const unread = () =>
			bea.client.get<{ unread: number }>(
				`/workspaces/${ws.slug}/notifications/unread`,
			);
		expect((await unread()).body.unread).toBe(2);
		const page = await bea.client.get(`/workspaces/${ws.slug}/notifications`);
		const parsed = conforms(NotificationPageDTO, page.body);
		expect(parsed.items.map((i) => i.kind)).toEqual(["assigned", "assigned"]);
		const marked = await bea.client.post<{ unread: number }>(
			`/workspaces/${ws.slug}/notifications/read`,
			{ ids: [parsed.items[0]?.id] },
		);
		expect(marked.body.unread).toBe(1);
		expect((await unread()).body.unread).toBe(1);
	});

	it("an admin makes an agent and its token; the agent works over Bearer; the run is listed and undone", async () => {
		const { t, ana, ws, open } = await bootWork();
		const agent = conforms(
			AgentDTO,
			(await ana.post(`/workspaces/${ws.id}/agents`, { name: "Ada" })).body,
		);
		const token = conforms(
			CreatedTokenDTO,
			(
				await ana.post(`/agents/${agent.id}/tokens`, {
					workspaceId: ws.id,
					name: "Claude Code",
					scope: "write",
					projectIds: [open.id],
					expiresInDays: 30,
				})
			).body,
		);
		const c = t.client({ origin: null });
		const h = bearer(token.token, { "ocicat-session": "corrida" });
		const made = await c.post<{ id: string }>(
			"/tasks",
			{ projectId: open.id, title: "Made by Ada" },
			h,
		);
		expect(made.status).toBe(201);
		const patched = await c.patch(
			`/tasks/${made.body.id}`,
			{ priority: "high" },
			h,
		);
		expect(patched.status).toBe(200);

		const sessions = await ana.get<unknown[]>(
			`/workspaces/${ws.id}/agent-sessions`,
		);
		const [session] = sessions.body.map((s) => conforms(AgentSessionDTO, s));
		expect(session?.userId).toBe(agent.id);
		expect(session?.tokenName).toBe("Claude Code");
		const undone = await ana.post<{ undone: number }>(
			`/workspaces/${ws.id}/agent-sessions/${session?.id}/undo`,
		);
		expect(undone.status).toBe(200);
		expect(undone.body.undone).toBe(2);
		const gone = await ana.get(`/tasks/${made.body.id}`);
		expect(gone.status).toBe(404);
	});
});
