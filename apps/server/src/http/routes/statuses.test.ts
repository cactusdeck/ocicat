import type { StatusDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

describe("status routes", () => {
	it("lists, creates, edits, moves and deletes with a replacement", async () => {
		const { ana, open } = await bootWork();
		const list = await ana.get<StatusDTO[]>(`/projects/${open.id}/statuses`);
		expect(list.body).toHaveLength(5);

		const created = await ana.post<StatusDTO>(`/projects/${open.id}/statuses`, {
			name: "QA",
			category: "started",
			color: "blue",
		});
		expect(created.status).toBe(201);

		const renamed = await ana.patch<StatusDTO>(`/statuses/${created.body.id}`, {
			name: "Pruebas",
		});
		expect(renamed.body.name).toBe("Pruebas");

		const first = list.body[0];
		const moved = await ana.post<StatusDTO>(
			`/statuses/${created.body.id}/move`,
			{ afterStatusId: first?.id ?? null },
		);
		expect(moved.status).toBe(200);

		const task = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "T",
			statusId: created.body.id,
		});
		const del = await ana.delete(
			`/statuses/${created.body.id}?replacement=${first?.id}`,
		);
		expect(del.status).toBe(204);
		const after = await ana.get<TaskDetailDTO>(`/tasks/${task.body.id}`);
		expect(after.body.statusId).toBe(first?.id);
	});

	it("deleting without a replacement is 422", async () => {
		const { ana, open } = await bootWork();
		const list = await ana.get<StatusDTO[]>(`/projects/${open.id}/statuses`);
		const res = await ana.delete<{ error: { code: string } }>(
			`/statuses/${list.body[0]?.id}`,
		);
		expect(res.status).toBe(422);
	});
});
