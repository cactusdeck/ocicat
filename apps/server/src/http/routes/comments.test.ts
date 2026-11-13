import type { CommentDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

describe("comment routes", () => {
	it("creates, edits and deletes; only the author edits", async () => {
		const { ana, bea, open } = await bootWork();
		const task = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "T",
		});
		const made = await ana.post<CommentDTO>(`/tasks/${task.body.id}/comments`, {
			body: "uno",
		});
		expect(made.status).toBe(201);
		const edited = await ana.patch<CommentDTO>(`/comments/${made.body.id}`, {
			body: "dos",
		});
		expect(edited.body.body).toBe("dos");
		const foreign = await bea.client.patch(`/comments/${made.body.id}`, {
			body: "x",
		});
		expect(foreign.status).toBe(403);
		const del = await ana.delete(`/comments/${made.body.id}`);
		expect(del.status).toBe(204);
	});
});
