import type {
	StatusDTO,
	TaskDetailDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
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
			name: "Testing",
		});
		expect(renamed.body.name).toBe("Testing");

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
			[bea.client, "does-not-exist", ""],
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

describe("WIP limit over REST", () => {
	it("sets and clears the limit, rejects out-of-range values and warns on move and create", async () => {
		const { ana, open } = await bootWork();
		const list = await ana.get<StatusDTO[]>(`/projects/${open.id}/statuses`);
		const [todo, doing] = list.body;
		expect(list.body.every((s) => s.wipLimit === null)).toBe(true);
		for (const bad of [0, 1000, "3"]) {
			const res = await ana.patch<{ error: { code: string } }>(
				`/statuses/${doing?.id}`,
				{ wipLimit: bad },
			);
			expect(res.status, String(bad)).toBe(422);
		}
		const set = await ana.patch<StatusDTO>(`/statuses/${doing?.id}`, {
			wipLimit: 1,
		});
		expect(set.body.wipLimit).toBe(1);
		const first = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "One",
			statusId: doing?.id,
		});
		expect(first.body.warnings).toBeUndefined();
		const second = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "Two",
			statusId: doing?.id,
		});
		expect(second.status).toBe(201);
		expect(second.body.warnings).toEqual([
			{ code: "wip_exceeded", statusId: doing?.id, count: 2, limit: 1 },
		]);
		const third = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "Three",
			statusId: todo?.id,
		});
		const moved = await ana.post<TaskSummaryDTO>(
			`/tasks/${third.body.id}/move`,
			{ statusId: doing?.id },
		);
		expect(moved.status).toBe(200);
		expect(moved.body.warnings?.[0]).toMatchObject({ count: 3, limit: 1 });
		const inside = await ana.post<TaskSummaryDTO>(
			`/tasks/${third.body.id}/move`,
			{ statusId: doing?.id, atStart: true },
		);
		expect(inside.body.warnings).toBeUndefined();
		const cleared = await ana.patch<StatusDTO>(`/statuses/${doing?.id}`, {
			wipLimit: null,
		});
		expect(cleared.body.wipLimit).toBeNull();
	});

	it("a token cannot set it (403)", async () => {
		const { t, ana, ws, open } = await bootWork();
		const list = await ana.get<StatusDTO[]>(`/projects/${open.id}/statuses`);
		const tok = await mintToken(ana, ws.id, { scope: "write" });
		const res = await t
			.client({ origin: null })
			.patch(
				`/statuses/${list.body[1]?.id}`,
				{ wipLimit: 2 },
				bearer(tok.token),
			);
		expect(res.status).toBe(403);
	});
});
