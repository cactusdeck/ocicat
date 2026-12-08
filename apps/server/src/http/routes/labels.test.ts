import type { LabelDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

describe("label routes", () => {
	it("creates, lists, renames and deletes", async () => {
		const { ana, bea, ws } = await bootWork();
		const created = await ana.post<LabelDTO>(`/workspaces/${ws.id}/labels`, {
			name: "bug",
			color: "red",
		});
		expect(created.status).toBe(201);
		const list = await bea.client.get<LabelDTO[]>(
			`/workspaces/${ws.id}/labels`,
		);
		expect(list.body.map((l) => l.name)).toEqual(["bug"]);
		const patched = await ana.patch<LabelDTO>(`/labels/${created.body.id}`, {
			name: "default",
		});
		expect(patched.body.name).toBe("default");
		const del = await ana.delete(`/labels/${created.body.id}`);
		expect(del.status).toBe(204);
		const empty = await ana.get<LabelDTO[]>(`/workspaces/${ws.id}/labels`);
		expect(empty.body).toEqual([]);
	});

	it("a duplicate name is 409", async () => {
		const { ana, ws } = await bootWork();
		const body = { name: "bug", color: "red" };
		await ana.post(`/workspaces/${ws.id}/labels`, body);
		const dup = await ana.post(`/workspaces/${ws.id}/labels`, body);
		expect(dup.status).toBe(409);
	});
});
