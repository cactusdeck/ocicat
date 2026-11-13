import type {
	RelationDTO,
	TaskDetailDTO,
	TaskPageDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; details?: Record<string, unknown> } };

describe("task routes", () => {
	it("lists with filters and pages by cursor", async () => {
		const { ana, open } = await bootWork();
		for (const title of ["uno", "dos", "tres"])
			await ana.post("/tasks", { projectId: open.id, title });
		const p1 = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks?limit=2`);
		expect(p1.body.items).toHaveLength(2);
		expect(p1.body.nextCursor).not.toBeNull();
		const p2 = await ana.get<TaskPageDTO>(
			`/projects/${open.id}/tasks?limit=2&cursor=${p1.body.nextCursor}`,
		);
		expect(p2.body.items).toHaveLength(1);
		const q = await ana.get<TaskPageDTO>(`/projects/${open.id}/tasks?q=dos`);
		expect(q.body.items.map((t) => t.title)).toEqual(["dos"]);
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

	it("an unknown task id is 404", async () => {
		const { ana, ws } = await bootWork();
		expect((await ana.get("/tasks/nope")).status).toBe(404);
		expect((await ana.get(`/workspaces/${ws.slug}/tasks/OPN-99`)).status).toBe(
			404,
		);
	});
});
