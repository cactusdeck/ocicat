import type { TaskDetailDTO, TemplateDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { createClient } from "../../testing/client";
import { bootWork } from "../../testing/work";

const body = (title = "Template") => ({
	type: "bug",
	title,
	description: "",
	priority: "high",
	labelIds: [],
	assigneeIds: [],
	estimate: null,
	fields: {},
	subtasks: ["First", "Second"],
});

describe("template routes", () => {
	it("creates, lists, reads, edits and deletes", async () => {
		const { ana, open } = await bootWork();
		const made = await ana.post<TemplateDTO>(`/projects/${open.id}/templates`, {
			name: "Bug",
			body: body(),
		});
		expect(made.status).toBe(201);
		const list = await ana.get<TemplateDTO[]>(`/projects/${open.id}/templates`);
		expect(list.body.map((t) => t.name)).toEqual(["Bug"]);
		const got = await ana.get<TemplateDTO>(`/templates/${made.body.id}`);
		expect(got.body.body.subtasks).toEqual(["First", "Second"]);
		const upd = await ana.patch<TemplateDTO>(`/templates/${made.body.id}`, {
			name: "Bug report",
		});
		expect(upd.body.name).toBe("Bug report");
		expect((await ana.delete(`/templates/${made.body.id}`)).status).toBe(204);
		expect((await ana.get(`/templates/${made.body.id}`)).status).toBe(404);
	});

	it("templateId on create adds the template's subtasks", async () => {
		const { ana, open } = await bootWork();
		const made = await ana.post<TemplateDTO>(`/projects/${open.id}/templates`, {
			name: "Bug",
			body: body(),
		});
		const task = await ana.post<TaskDetailDTO>("/tasks", {
			projectId: open.id,
			title: "With a template",
			templateId: made.body.id,
		});
		expect(task.status).toBe(201);
		expect(task.body.subtasks.total).toBe(2);
	});

	it("a stranger sees 404; a guest with a grant reads but cannot write (403)", async () => {
		const { ana, gus, open } = await bootWork();
		const made = await ana.post<TemplateDTO>(`/projects/${open.id}/templates`, {
			name: "Bug",
			body: body(),
		});
		expect(
			(await gus.client.get(`/projects/${open.id}/templates`)).status,
		).toBe(404);
		expect((await gus.client.get(`/templates/${made.body.id}`)).status).toBe(
			404,
		);
		await ana.put(`/projects/${open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [gus.user.id],
		});
		expect((await gus.client.get(`/templates/${made.body.id}`)).status).toBe(
			200,
		);
		for (const res of [
			await gus.client.post(`/projects/${open.id}/templates`, {
				name: "X",
				body: body(),
			}),
			await gus.client.patch(`/templates/${made.body.id}`, { name: "Y" }),
			await gus.client.delete(`/templates/${made.body.id}`),
		])
			expect(res.status).toBe(403);
	});

	it("a write token manages templates; a read token only reads", async () => {
		const s = await bootWork();
		const anon = () =>
			createClient(s.t.app, s.t.config.publicUrl, { origin: null });
		const write = await mintToken(s.ana, s.ws.id);
		const read = await mintToken(s.ana, s.ws.id, { scope: "read" });
		const made = await anon().post<TemplateDTO>(
			`/projects/${s.open.id}/templates`,
			{ name: "Bug", body: body() },
			bearer(write.token),
		);
		expect(made.status).toBe(201);
		const upd = await anon().patch<TemplateDTO>(
			`/templates/${made.body.id}`,
			{ name: "Bug report" },
			bearer(write.token),
		);
		expect(upd.status).toBe(200);
		for (const path of [
			`/projects/${s.open.id}/templates`,
			`/templates/${made.body.id}`,
		])
			expect((await anon().get(path, bearer(read.token))).status).toBe(200);
		for (const [method, path, payload] of [
			["POST", `/projects/${s.open.id}/templates`, { name: "Z", body: body() }],
			["PATCH", `/templates/${made.body.id}`, { name: "Z" }],
			["DELETE", `/templates/${made.body.id}`, undefined],
		] as const)
			expect(
				(await anon().request(method, path, payload, bearer(read.token)))
					.status,
				`${method} ${path}`,
			).toBe(403);
		expect(
			(await anon().delete(`/templates/${made.body.id}`, bearer(write.token)))
				.status,
		).toBe(204);
	});
});
