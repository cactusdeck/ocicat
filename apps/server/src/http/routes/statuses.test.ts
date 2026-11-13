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

	it("deleting without a replacement is the same static 422 for visible, hidden and missing statuses", async () => {
		const { ana, bea, open, secret } = await bootWork();
		const visible = await ana.get<StatusDTO[]>(`/projects/${open.id}/statuses`);
		const hidden = await ana.get<StatusDTO[]>(
			`/projects/${secret.id}/statuses`,
		);
		const bodies: unknown[] = [];
		for (const [client, id, query] of [
			[ana, visible.body[0]?.id, ""],
			[ana, visible.body[0]?.id, "?replacement="],
			[bea.client, hidden.body[0]?.id, ""],
			[bea.client, "no-existe", ""],
		] as const) {
			const res = await client.delete<{
				error: { code: string; details?: { field?: string } };
			}>(`/statuses/${id}${query}`);
			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe("validation");
			expect(res.body.error.details?.field).toBe("replacement");
			bodies.push(res.body);
		}
		for (const b of bodies) expect(b).toEqual(bodies[0]);
	});
});
