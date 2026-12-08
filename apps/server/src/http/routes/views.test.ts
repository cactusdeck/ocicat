import { createView } from "@cactusdeck/pulso-core";
import { type ViewConfig, ViewDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

const config: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "createdAt", dir: "asc" },
	groupBy: "none",
};
const body = (
	extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
	projectId: null,
	name: "My tasks",
	shared: false,
	config,
	...extra,
});

describe("saved views routes", () => {
	it("POST 201, GET 200, PATCH 200, DELETE 204", async () => {
		const { ana, ws } = await bootWork();
		const made = await ana.post<ViewDTO>(
			`/workspaces/${ws.slug}/views`,
			body(),
		);
		expect(made.status).toBe(201);
		ViewDTO.parse(made.body);
		expect(made.body.mine).toBe(true);
		expect(made.body.workspaceId).toBe(ws.id);
		const list = await ana.get<ViewDTO[]>(`/workspaces/${ws.id}/views`);
		expect(list.status).toBe(200);
		list.body.forEach((v) => {
			ViewDTO.parse(v);
		});
		expect(list.body.map((v) => v.id)).toEqual([made.body.id]);
		const patched = await ana.patch<ViewDTO>(`/views/${made.body.id}`, {
			name: "Other",
		});
		expect(patched.status).toBe(200);
		ViewDTO.parse(patched.body);
		expect(patched.body.name).toBe("Other");
		const del = await ana.delete(`/views/${made.body.id}`);
		expect(del.status).toBe(204);
		const after = await ana.get<ViewDTO[]>(`/workspaces/${ws.id}/views`);
		expect(after.body).toEqual([]);
	});

	it("projectId in the query selects the project's views; none selects the workspace's", async () => {
		const { ana, ws, open } = await bootWork();
		await ana.post(`/workspaces/${ws.id}/views`, body({ name: "Space" }));
		await ana.post(
			`/workspaces/${ws.id}/views`,
			body({ name: "Project", projectId: open.id }),
		);
		const w = await ana.get<ViewDTO[]>(`/workspaces/${ws.id}/views`);
		expect(w.body.map((v) => v.name)).toEqual(["Space"]);
		const p = await ana.get<ViewDTO[]>(
			`/workspaces/${ws.id}/views?projectId=${open.id}`,
		);
		expect(p.body.map((v) => v.name)).toEqual(["Project"]);
	});

	it("the path decides the workspace, not the body", async () => {
		const { ana, ws } = await bootWork();
		const res = await ana.post<ViewDTO>(
			`/workspaces/${ws.id}/views`,
			body({ workspaceId: "other" }),
		);
		expect(res.status).toBe(201);
		expect(res.body.workspaceId).toBe(ws.id);
	});

	it("an unknown workspace is 404 for listing and creating", async () => {
		const { ana } = await bootWork();
		const list = await ana.get<ErrorBody>("/workspaces/inventado/views");
		const make = await ana.post<ErrorBody>(
			"/workspaces/inventado/views",
			body(),
		);
		expect(list.status).toBe(404);
		expect(make.status).toBe(404);
		expect(list.body.error.code).toBe("not_found");
	});

	it("an empty ?projectId= is a project that does not exist, not the workspace's views", async () => {
		const { ana, ws } = await bootWork();
		await ana.post(`/workspaces/${ws.id}/views`, body({ name: "Space" }));
		const empty = await ana.get<ErrorBody>(
			`/workspaces/${ws.id}/views?projectId=`,
		);
		const invented = await ana.get<ErrorBody>(
			`/workspaces/${ws.id}/views?projectId=inventado`,
		);
		expect(empty.status).toBe(404);
		expect(empty.body).toEqual(invented.body);
	});

	it("a foreign Origin is refused on every unsafe route", async () => {
		const { ana, ws } = await bootWork();
		const made = await ana.post<ViewDTO>(`/workspaces/${ws.id}/views`, body());
		const evil = { origin: "https://evil.example" };
		for (const [m, p, b] of [
			["POST", `/workspaces/${ws.id}/views`, body()],
			["PATCH", `/views/${made.body.id}`, { name: "x" }],
			["DELETE", `/views/${made.body.id}`, undefined],
		] as const) {
			const res = await ana.request<ErrorBody>(m, p, b, evil);
			expect(res.status, `${m} ${p}`).toBe(403);
		}
		const still = await ana.get<ViewDTO[]>(`/workspaces/${ws.id}/views`);
		expect(still.body).toHaveLength(1);
		expect(still.body[0]?.name).toBe("My tasks");
	});

	it("401 without a session on every route", async () => {
		const { t, ana, ws } = await bootWork();
		const made = await ana.post<ViewDTO>(`/workspaces/${ws.id}/views`, body());
		const anon = t.client();
		for (const [m, p, b] of [
			["GET", `/workspaces/${ws.id}/views`, undefined],
			["POST", `/workspaces/${ws.id}/views`, body()],
			["PATCH", `/views/${made.body.id}`, { name: "x" }],
			["DELETE", `/views/${made.body.id}`, undefined],
		] as const) {
			const res = await anon.request<ErrorBody>(m, p, b);
			expect(res.status, `${m} ${p}`).toBe(401);
			expect(res.body.error.code).toBe("unauthenticated");
		}
	});

	it("another member's personal view is 404 (same body as an invented id)", async () => {
		const { ana, bea, ws } = await bootWork();
		const made = await ana.post<ViewDTO>(`/workspaces/${ws.id}/views`, body());
		const list = await bea.client.get<ViewDTO[]>(`/workspaces/${ws.id}/views`);
		expect(list.body).toEqual([]);
		const patch = await bea.client.patch<ErrorBody>(`/views/${made.body.id}`, {
			name: "x",
		});
		const del = await bea.client.delete<ErrorBody>(`/views/${made.body.id}`);
		const invented = await bea.client.delete<ErrorBody>("/views/inventada");
		expect(patch.status).toBe(404);
		expect(del.status).toBe(404);
		expect(del.body).toEqual(invented.body);
	});

	it("422 with details.field", async () => {
		const { ana, ws } = await bootWork();
		const url = `/workspaces/${ws.id}/views`;
		const badValue = await ana.post<ErrorBody>(
			url,
			body({
				config: {
					...config,
					filter: {
						conditions: [
							{ field: "priority", op: "is", values: ["very-high"] },
						],
					},
				},
			}),
		);
		expect(badValue.status).toBe(422);
		expect(String(badValue.body.error.details?.field)).toBe(
			"config.filter.conditions.0.values.0",
		);
		const badSort = await ana.post<ErrorBody>(
			url,
			body({ config: { ...config, sort: { field: "x", dir: "asc" } } }),
		);
		expect(String(badSort.body.error.details?.field)).toBe("config.sort.field");
		const noName = await ana.post<ErrorBody>(url, body({ name: "" }));
		expect(noName.status).toBe(422);
		expect(noName.body.error.details?.field).toBe("name");
		const made = await ana.post<ViewDTO>(url, body());
		const empty = await ana.patch<ErrorBody>(`/views/${made.body.id}`, {});
		expect(empty.status).toBe(422);
	});

	it("403 when sharing without permission (a guest with a grant)", async () => {
		const { ana, gus, ws, open } = await bootWork();
		await ana.put(`/projects/${open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [gus.user.id],
		});
		const res = await gus.client.post<ErrorBody>(
			`/workspaces/${ws.id}/views`,
			body({ projectId: open.id, shared: true }),
		);
		expect(res.status).toBe(403);
		expect(res.body.error.code).toBe("forbidden");
		const mine = await gus.client.post<ViewDTO>(
			`/workspaces/${ws.id}/views`,
			body({ projectId: open.id }),
		);
		expect(mine.status).toBe(201);
		const share = await gus.client.patch<ErrorBody>(`/views/${mine.body.id}`, {
			shared: true,
		});
		expect(share.status).toBe(403);
	});

	it("409 on an archived project and when the cap is reached", async () => {
		const { t, admin, ana, ws, open } = await bootWork();
		const full = await ana.post<ViewDTO>(
			`/workspaces/${ws.id}/views`,
			body({ name: "v0" }),
		);
		for (let i = 1; i < 100; i++)
			await createView(t.ctx, admin, {
				workspaceId: ws.id,
				projectId: null,
				name: `v${i}`,
				shared: false,
				config,
			});
		const capped = await ana.post<ErrorBody>(
			`/workspaces/${ws.id}/views`,
			body({ name: "one more" }),
		);
		expect(capped.status).toBe(409);
		expect(capped.body.error.code).toBe("conflict");
		expect(full.status).toBe(201);

		const view = await ana.post<ViewDTO>(
			`/workspaces/${ws.id}/views`,
			body({ projectId: open.id }),
		);
		await ana.post(`/projects/${open.id}/archive`);
		const create = await ana.post<ErrorBody>(
			`/workspaces/${ws.id}/views`,
			body({ projectId: open.id, name: "new" }),
		);
		expect(create.status).toBe(409);
		const patch = await ana.patch<ErrorBody>(`/views/${view.body.id}`, {
			name: "x",
		});
		expect(patch.status).toBe(409);
		const del = await ana.delete(`/views/${view.body.id}`);
		expect(del.status).toBe(204);
	});
});
