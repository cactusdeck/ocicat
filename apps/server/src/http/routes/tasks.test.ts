import type {
	ProjectDependenciesDTO,
	ProjectDetailDTO,
	RelationDTO,
	TaskDetailDTO,
	TaskPageDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; details?: Record<string, unknown> } };

describe("task routes", () => {
	it("lists with filters and pages by cursor", async () => {
		const { ana, open } = await bootWork();
		for (const title of ["one", "two", "three"])
			await ana.post("/tasks", { projectId: open.id, title });
		const p1 = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks?limit=2`);
		expect(p1.body.items).toHaveLength(2);
		expect(p1.body.nextCursor).not.toBeNull();
		const p2 = await ana.get<TaskPageDTO>(
			`/projects/${open.id}/tasks?limit=2&cursor=${p1.body.nextCursor}`,
		);
		expect(p2.body.items).toHaveLength(1);
		const q = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks?q=two`);
		expect(q.body.items.map((t) => t.title)).toEqual(["two"]);
	});

	it("adds and removes a relation; a self relation is 422", async () => {
		const { ana, open } = await bootWork();
		const a = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "A",
		});
		const b = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "B",
		});
		const rel = await ana.post<RelationDTO>(`/tasks/${a.body.id}/relations`, {
			type: "blocks",
			taskId: b.body.ref,
		});
		expect(rel.status).toBe(201);
		const detail = await ana.get<TaskDetailDTO>(`/tasks/${a.body.id}`);
		expect(detail.body.relations).toHaveLength(1);
		const self = await ana.post<ErrorBody>(`/tasks/${a.body.id}/relations`, {
			type: "relates",
			taskId: a.body.id,
		});
		expect(self.status).toBe(422);
		const del = await ana.delete(`/relations/${rel.body.id}`);
		expect(del.status).toBe(204);
		const after = await ana.get<TaskDetailDTO>(`/tasks/${a.body.id}`);
		expect(after.body.relations).toHaveLength(0);
	});

	it("lists the project's blocks relations and answers 404 to who cannot read the project", async () => {
		const { ana, bea, open, secret } = await bootWork();
		const mk = async (title: string) =>
			(await ana.post<TaskDetailDTO>("/tasks", { projectId: open.id, title }))
				.body;
		const [a, b, c] = [await mk("A"), await mk("B"), await mk("C")];
		await ana.post(`/tasks/${a.id}/relations`, {
			type: "blocks",
			taskId: b.id,
		});
		await ana.post(`/tasks/${b.id}/relations`, {
			type: "relates",
			taskId: c.id,
		});
		const res = await ana.get<ProjectDependenciesDTO>(
			`/projects/${open.id}/dependencies`,
		);
		expect(res.status).toBe(200);
		expect(res.body.dependencies).toHaveLength(1);
		expect(res.body.dependencies[0]).toMatchObject({
			fromTaskId: a.id,
			toTaskId: b.id,
		});
		expect(res.body.external).toEqual([]);
		const stranger = await bea.client.get<ErrorBody>(
			`/projects/${secret.id}/dependencies`,
		);
		const missing = await bea.client.get<ErrorBody>(
			"/projects/nope/dependencies",
		);
		expect(stranger.status).toBe(404);
		expect(stranger.body).toEqual(missing.body);
	});

	it("rejects a transitive blocks cycle with 409", async () => {
		const { ana, open } = await bootWork();
		const mk = async (title: string) =>
			(await ana.post<TaskDetailDTO>("/tasks", { projectId: open.id, title }))
				.body;
		const [a, b, c] = [await mk("A"), await mk("B"), await mk("C")];
		await ana.post(`/tasks/${a.id}/relations`, {
			type: "blocks",
			taskId: b.id,
		});
		await ana.post(`/tasks/${b.id}/relations`, {
			type: "blocks",
			taskId: c.id,
		});
		const res = await ana.post<ErrorBody>(`/tasks/${c.id}/relations`, {
			type: "blocks",
			taskId: a.id,
		});
		expect(res.status).toBe(409);
		expect(res.body.error.details?.path).toEqual([c.ref, a.ref, b.ref, c.ref]);
	});

	it("moves to the end of a column with atEnd and rejects atEnd with a reference", async () => {
		const { ana, open } = await bootWork();
		const ids: string[] = [];
		for (const title of ["one", "two", "three"]) {
			const r = await ana.post<TaskDetailDTO>("/tasks", {
				projectId: open.id,
				title,
			});
			ids.push(r.body.id);
		}
		const moved = await ana.post<TaskSummaryDTO>(`/tasks/${ids[0]}/move`, {
			atEnd: true,
		});
		expect(moved.status).toBe(200);
		const page = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks`);
		expect(page.body.items.map((t) => t.title)).toEqual([
			"two",
			"three",
			"one",
		]);
		const bad = await ana.post<ErrorBody>(`/tasks/${ids[0]}/move`, {
			atEnd: true,
			afterTaskId: ids[1],
		});
		expect(bad.status).toBe(422);
	});

	it("moves the status only when no position is given, and rejects an empty body", async () => {
		const { ana, open } = await bootWork();
		const made = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "one",
		});
		const detail = await ana.get<TaskDetailDTO>(`/tasks/${made.body.id}`);
		const other = (
			await ana.get<ProjectDetailDTO>(
				`/workspaces/${open.workspaceId}/projects/${open.key}`,
			)
		).body.statuses.find((s) => s.id !== detail.body.statusId);
		const moved = await ana.post<TaskSummaryDTO>(
			`/tasks/${made.body.id}/move`,
			{
				statusId: other?.id,
			},
		);
		expect(moved.status).toBe(200);
		expect(moved.body.statusId).toBe(other?.id);
		expect(moved.body.rank).toBe(detail.body.rank);
		const empty = await ana.post<ErrorBody>(`/tasks/${made.body.id}/move`, {});
		expect(empty.status).toBe(422);
	});

	it("an unknown task id is 404", async () => {
		const { ana, ws } = await bootWork();
		expect((await ana.get("/tasks/nope")).status).toBe(404);
		expect((await ana.get(`/workspaces/${ws.slug}/tasks/OPN-99`)).status).toBe(
			404,
		);
	});

	it("an invalid body answers the same for a hidden task and a missing one", async () => {
		const { bea, secretTask } = await bootWork();
		const hidden = await bea.client.patch<ErrorBody>(
			`/tasks/${secretTask.id}`,
			{ priority: "very-high" },
		);
		const missing = await bea.client.patch<ErrorBody>("/tasks/does-not-exist", {
			priority: "very-high",
		});
		expect(hidden.status).toBe(422);
		expect(hidden.body).toEqual(missing.body);
	});

	it("needs a session (401) and a same-origin request on writes (403)", async () => {
		const { t, open } = await bootWork();
		const anon = t.client();
		expect((await anon.get(`/projects/${open.id}/tasks`)).status).toBe(401);
		const foreign = t.client({ origin: "https://evil.example" });
		const res = await foreign.post("/tasks", {
			projectId: open.id,
			title: "x",
		});
		expect(res.status).toBe(403);
	});
});
