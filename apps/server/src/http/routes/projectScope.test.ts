import {
	addAttachment,
	createComment,
	createLabel,
} from "@cactusdeck/pulso-core";
import type { CommentDTO, StatusDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

type Row = [method: string, path: string, body?: unknown];

describe("project-scoped routes hide the project from outsiders", () => {
	it("a member without a grant and a guest without a grant get 404 on every route", async () => {
		const { t, ana, admin, bea, gus, ws, secret, secretTask } =
			await bootWork();
		const statuses = await ana.get<StatusDTO[]>(
			`/projects/${secret.id}/statuses`,
		);
		const [first, second] = statuses.body;
		const other = await ana.post<{ id: string }>("/tasks", {
			projectId: secret.id,
			title: "Otra",
		});
		const rel = await ana.post<{ id: string }>(
			`/tasks/${secretTask.id}/relations`,
			{ type: "relates", taskId: other.body.id },
		);
		const comment: CommentDTO = await createComment(
			t.ctx,
			admin,
			secretTask.id,
			{ body: "secreto" },
		);
		const file = await addAttachment(
			t.ctx,
			admin,
			secretTask.id,
			{ name: "plano-secreto.txt", contentType: "text/plain" },
			new TextEncoder().encode("hola"),
		);
		await createLabel(t.ctx, admin, ws.id, { name: "x", color: "red" });

		const sharedView = await ana.post<{ id: string }>(
			`/workspaces/${ws.id}/views`,
			{
				projectId: secret.id,
				name: "Vista secreta",
				shared: true,
				config: {
					layout: "list",
					filter: { conditions: [] },
					sort: { field: "createdAt", dir: "asc" },
					groupBy: "none",
				},
			},
		);
		const search = {
			filter: { conditions: [] },
			sort: { field: "createdAt", dir: "asc" },
			today: "2026-11-13",
		};

		const rows: Row[] = [
			[
				"POST",
				`/workspaces/${ws.id}/tasks/search`,
				{ ...search, projectId: secret.id },
			],
			[
				"POST",
				`/workspaces/${ws.id}/tasks/counts`,
				{
					filter: search.filter,
					today: search.today,
					projectId: secret.id,
					groupBy: "status",
				},
			],
			["GET", `/workspaces/${ws.id}/views?projectId=${secret.id}`],
			[
				"POST",
				`/workspaces/${ws.id}/views`,
				{
					projectId: secret.id,
					name: "x",
					shared: false,
					config: {
						layout: "list",
						filter: { conditions: [] },
						sort: { field: "createdAt", dir: "asc" },
						groupBy: "none",
					},
				},
			],
			["PATCH", `/views/${sharedView.body.id}`, { name: "Otro" }],
			["DELETE", `/views/${sharedView.body.id}`],
			["GET", `/workspaces/${ws.slug}/projects/SEC`],
			["PATCH", `/projects/${secret.id}`, { name: "Otro" }],
			["POST", `/projects/${secret.id}/archive`],
			["POST", `/projects/${secret.id}/unarchive`],
			["GET", `/projects/${secret.id}/access`],
			[
				"PUT",
				`/projects/${secret.id}/access`,
				{ visibility: "restricted", teamIds: [], memberIds: [] },
			],
			["GET", `/projects/${secret.id}/people`],
			["GET", `/projects/${secret.id}/statuses`],
			[
				"POST",
				`/projects/${secret.id}/statuses`,
				{ name: "QA", category: "started", color: "blue" },
			],
			["PATCH", `/statuses/${first?.id}`, { name: "Z" }],
			["POST", `/statuses/${first?.id}/move`, { afterStatusId: null }],
			["DELETE", `/statuses/${first?.id}?replacement=${second?.id}`],
			["GET", `/projects/${secret.id}/tasks`],
			["POST", "/tasks", { projectId: secret.id, title: "x" }],
			["GET", `/tasks/${secretTask.id}`],
			["GET", `/workspaces/${ws.slug}/tasks/SEC-1`],
			["PATCH", `/tasks/${secretTask.id}`, { title: "y" }],
			["POST", `/tasks/${secretTask.id}/move`, { afterTaskId: null }],
			["DELETE", `/tasks/${secretTask.id}`],
			["POST", `/tasks/${secretTask.id}/restore`],
			[
				"POST",
				`/tasks/${secretTask.id}/relations`,
				{ type: "relates", taskId: other.body.id },
			],
			["DELETE", `/relations/${rel.body.id}`],
			["GET", `/tasks/${secretTask.id}/activity`],
			["POST", `/tasks/${secretTask.id}/comments`, { body: "hola" }],
			["PATCH", `/comments/${comment.id}`, { body: "z" }],
			["DELETE", `/comments/${comment.id}`],
			["PUT", `/comments/${comment.id}/reactions/%2B1`],
			["DELETE", `/comments/${comment.id}/reactions/%2B1`],
			["POST", `/tasks/${secretTask.id}/attachments?name=a.txt`, "x"],
			["GET", `/attachments/${file.id}/content`],
			["DELETE", `/attachments/${file.id}`],
		];
		expect(rows.length).toBeGreaterThanOrEqual(37);

		for (const [who, client] of [
			["member", bea.client],
			["guest", gus.client],
		] as const) {
			for (const [method, path, body] of rows) {
				const res = await client.request<{ error: { code: string } }>(
					method,
					path,
					body,
				);
				expect(
					{ who, method, path, status: res.status },
					`${who} ${method} ${path}`,
				).toEqual({ who, method, path, status: 404 });
				expect(res.text).not.toContain("Secret");
				expect(res.text).not.toContain("Vista secreta");
				expect(res.text).not.toContain("plano-secreto");
			}
		}
	});
});
