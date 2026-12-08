import type { CustomFieldDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { createClient } from "../../testing/client";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string } };

describe("custom field routes", () => {
	it("creates, lists, edits, moves, counts usage and deletes", async () => {
		const { ana, open } = await bootWork();
		const sel = await ana.post<CustomFieldDTO>(`/projects/${open.id}/fields`, {
			name: "Environment",
			kind: "select",
			options: [{ name: "Prod" }, { name: "Dev" }],
		});
		expect(sel.status).toBe(201);
		const txt = await ana.post<CustomFieldDTO>(`/projects/${open.id}/fields`, {
			name: "Note",
			kind: "text",
		});
		expect(txt.status).toBe(201);

		const list = await ana.get<CustomFieldDTO[]>(`/projects/${open.id}/fields`);
		expect(list.body.map((f) => f.name)).toEqual(["Environment", "Note"]);

		const renamed = await ana.patch<CustomFieldDTO>(`/fields/${sel.body.id}`, {
			name: "Ambiente",
		});
		expect(renamed.body.name).toBe("Ambiente");

		const moved = await ana.post<CustomFieldDTO>(
			`/fields/${txt.body.id}/move`,
			{ afterFieldId: null },
		);
		expect(moved.status).toBe(200);
		const after = await ana.get<CustomFieldDTO[]>(
			`/projects/${open.id}/fields`,
		);
		expect(after.body.map((f) => f.name)).toEqual(["Note", "Ambiente"]);

		const prod = sel.body.options[0]?.id ?? "";
		const task = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "T",
			fields: { [sel.body.id]: prod },
		});
		expect(task.status).toBe(201);
		const all = await ana.get<{ count: number }>(
			`/fields/${sel.body.id}/usage`,
		);
		expect(all.body).toEqual({ count: 1 });
		const one = await ana.get<{ count: number }>(
			`/fields/${sel.body.id}/usage?option=${sel.body.options[1]?.id}`,
		);
		expect(one.body).toEqual({ count: 0 });

		expect((await ana.delete(`/fields/${sel.body.id}`)).status).toBe(204);
		const left = await ana.get<CustomFieldDTO[]>(`/projects/${open.id}/fields`);
		expect(left.body).toHaveLength(1);
	});

	it("values and type travel in POST and PATCH /tasks; the epic link too", async () => {
		const { ana, open } = await bootWork();
		const f = await ana.post<CustomFieldDTO>(`/projects/${open.id}/fields`, {
			name: "Hours",
			kind: "number",
		});
		const epic = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "Épica",
			type: "epic",
		});
		expect(epic.body.type).toBe("epic");
		const task = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "Child",
			type: "bug",
			epicId: epic.body.id,
			fields: { [f.body.id]: 3 },
		});
		expect(task.status).toBe(201);
		expect(task.body.type).toBe("bug");
		expect(task.body.epicId).toBe(epic.body.id);
		expect(task.body.fields[f.body.id]).toBe(3);
		const patched = await ana.patch<TaskDetailDTO>(`/tasks/${task.body.id}`, {
			type: "story",
			fields: { [f.body.id]: 8 },
		});
		expect(patched.body.type).toBe("story");
		expect(patched.body.fields[f.body.id]).toBe(8);
	});

	it("search reports ignoredConditions for a deleted field", async () => {
		const { ana, ws, open } = await bootWork();
		const f = await ana.post<CustomFieldDTO>(`/projects/${open.id}/fields`, {
			name: "Note",
			kind: "text",
		});
		await ana.delete(`/fields/${f.body.id}`);
		const res = await ana.post<{ ignoredConditions?: string[] }>(
			`/workspaces/${ws.id}/tasks/search`,
			{
				filter: {
					conditions: [{ field: `cf:${f.body.id}`, op: "is", values: ["x"] }],
				},
				sort: { field: "dueDate", dir: "asc" },
				today: "2026-11-13",
			},
		);
		expect(res.status).toBe(200);
		expect(res.body.ignoredConditions).toEqual([`cf:${f.body.id}`]);
	});

	it("a stranger sees 404; a guest with a grant reads but cannot manage (403)", async () => {
		const { ana, gus, open } = await bootWork();
		const f = await ana.post<CustomFieldDTO>(`/projects/${open.id}/fields`, {
			name: "Note",
			kind: "text",
		});
		const blind = await gus.client.get<ErrorBody>(
			`/projects/${open.id}/fields`,
		);
		expect(blind.status).toBe(404);
		await ana.put(`/projects/${open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [gus.user.id],
		});
		expect((await gus.client.get(`/projects/${open.id}/fields`)).status).toBe(
			200,
		);
		for (const res of [
			await gus.client.post(`/projects/${open.id}/fields`, {
				name: "X",
				kind: "text",
			}),
			await gus.client.patch(`/fields/${f.body.id}`, { name: "Y" }),
			await gus.client.post(`/fields/${f.body.id}/move`, {
				afterFieldId: null,
			}),
			await gus.client.get(`/fields/${f.body.id}/usage`),
			await gus.client.delete(`/fields/${f.body.id}`),
		])
			expect(res.status).toBe(403);
	});

	it("tokens read fields and usage, set values, but never manage them", async () => {
		const s = await bootWork();
		const f = await s.ana.post<CustomFieldDTO>(
			`/projects/${s.open.id}/fields`,
			{
				name: "Note",
				kind: "text",
			},
		);
		const anon = () =>
			createClient(s.t.app, s.t.config.publicUrl, { origin: null });
		const write = await mintToken(s.ana, s.ws.id);
		const read = await mintToken(s.ana, s.ws.id, { scope: "read" });
		for (const tok of [write, read]) {
			const list = await anon().get<CustomFieldDTO[]>(
				`/projects/${s.open.id}/fields`,
				bearer(tok.token),
			);
			expect(list.status).toBe(200);
			expect(list.body).toHaveLength(1);
		}
		// Usage needs project.manage: allowed on the route, refused by core for a token.
		const usage = await anon().get(
			`/fields/${f.body.id}/usage`,
			bearer(write.token),
		);
		expect(usage.status).toBe(403);
		for (const [method, path, body] of [
			["POST", `/projects/${s.open.id}/fields`, { name: "Z", kind: "text" }],
			["PATCH", `/fields/${f.body.id}`, { name: "Z" }],
			["POST", `/fields/${f.body.id}/move`, { afterFieldId: null }],
			["DELETE", `/fields/${f.body.id}`, undefined],
		] as const) {
			const res = await anon().request<ErrorBody>(
				method,
				path,
				body,
				bearer(write.token),
			);
			expect(res.status, `${method} ${path}`).toBe(403);
		}
		const set = await anon().post<TaskDetailDTO>(
			"/tasks",
			{
				projectId: s.open.id,
				title: "With a value",
				fields: { [f.body.id]: "hello" },
			},
			bearer(write.token),
		);
		expect(set.status).toBe(201);
		expect(set.body.fields[f.body.id]).toBe("hello");
	});
});
