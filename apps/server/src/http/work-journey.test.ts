import {
	ActivityPageDTO,
	CommentDTO,
	ProjectDetailDTO,
	TaskDetailDTO,
	TaskPageDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

/** What the real server sends must satisfy the schema the web checks it against. */
const conforms = <T>(schema: { parse: (v: unknown) => T }, body: unknown): T =>
	schema.parse(body);

describe("work journey", () => {
	it("project -> task -> edit -> move -> comment -> activity -> delete -> restore", async () => {
		const { ana, ws } = await bootWork();
		const created = await ana.post<ProjectDetailDTO>(
			`/workspaces/${ws.id}/projects`,
			{ name: "Plataforma", key: "PUL" },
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
			title: "Primera",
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
			{ body: "Vamos bien" },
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
			{ body: "Hola" },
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

	it("an outsider guessing a reference gets 404", async () => {
		const { bea, ws } = await bootWork();
		const res = await bea.client.get<ErrorBody>(
			`/workspaces/${ws.slug}/tasks/SEC-1`,
		);
		expect(res.status).toBe(404);
		expect(res.text).not.toContain("Secreta");
	});

	it("rejects bad values with 422 and details", async () => {
		const { ana, open } = await bootWork();
		const made = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "T",
		});

		const bad = await ana.patch<ErrorBody>(`/tasks/${made.body.id}`, {
			priority: "altísima",
		});
		expect(bad.status).toBe(422);
		expect(bad.body.error.details?.field).toBe("priority");

		const foreign = await ana.post<ErrorBody>("/tasks", {
			projectId: open.id,
			title: "x",
			statusId: "no-es-de-este-proyecto",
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
			description: "Larga",
		});
		const page = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks`);
		expect(page.status).toBe(200);
		conforms(TaskPageDTO, page.body);
		expect(page.body.items).toHaveLength(1);
		expect(page.body.items[0]).not.toHaveProperty("description");
	});
});
