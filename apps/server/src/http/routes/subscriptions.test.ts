import { createTask } from "@cactusdeck/pulso-core";
import type { ProjectDetailDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; message: string } };

async function boot() {
	const w = await bootWork();
	const task = await createTask(w.t.ctx, w.admin, {
		projectId: w.open.id,
		title: "Open task",
	});
	return { ...w, task };
}

describe("PUT/DELETE /tasks/:id/subscription", () => {
	it("follows and unfollows; the detail says so", async () => {
		const w = await boot();
		const bea = w.bea.client;
		const path = `/tasks/${w.task.id}/subscription`;
		const put = await bea.put<{ state: string }>(path);
		expect(put.status).toBe(200);
		expect(put.body).toEqual({ state: "following" });
		const seen = await bea.get<TaskDetailDTO>(`/tasks/${w.task.id}`);
		expect(seen.body.following).toBe(true);
		const del = await bea.delete<{ state: string }>(path);
		expect(del.status).toBe(200);
		expect(del.body).toEqual({ state: "muted" });
		expect(
			(await bea.get<TaskDetailDTO>(`/tasks/${w.task.id}`)).body.following,
		).toBe(false);
	});

	it("a task the person cannot read answers like one that does not exist", async () => {
		const w = await boot();
		const bea = w.bea.client;
		for (const method of ["put", "delete"] as const) {
			const hidden = await bea[method]<ErrorBody>(
				`/tasks/${w.secretTask.id}/subscription`,
			);
			const ghost = await bea[method]<ErrorBody>(
				"/tasks/does-not-exist/subscription",
			);
			expect(hidden.status).toBe(404);
			expect(hidden.body).toEqual(ghost.body);
		}
	});

	it("401 without a session; 403 with a token", async () => {
		const w = await boot();
		const anon = await w.t
			.client()
			.put<ErrorBody>(`/tasks/${w.task.id}/subscription`);
		expect(anon.status).toBe(401);
		const tok = await mintToken(w.ana, w.ws.id);
		const c = w.t.client({ origin: null });
		for (const [method, path] of [
			["PUT", `/tasks/${w.task.id}/subscription`],
			["DELETE", `/tasks/${w.task.id}/subscription`],
			["PUT", `/projects/${w.open.id}/subscription`],
			["DELETE", `/projects/${w.open.id}/subscription`],
		] as const) {
			const res = await c.request<ErrorBody>(
				method,
				path,
				undefined,
				bearer(tok.token),
			);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
		}
	});
});

describe("PUT/DELETE /projects/:id/subscription", () => {
	it("follows and unfollows; the detail says so", async () => {
		const w = await boot();
		const bea = w.bea.client;
		const path = `/projects/${w.open.id}/subscription`;
		expect((await bea.put<{ state: string }>(path)).body).toEqual({
			state: "following",
		});
		const detail = await bea.get<ProjectDetailDTO>(
			`/workspaces/${w.ws.id}/projects/OPN`,
		);
		expect(detail.body.following).toBe(true);
		expect((await bea.delete<{ state: string }>(path)).body).toEqual({
			state: "none",
		});
		expect(
			(await bea.get<ProjectDetailDTO>(`/workspaces/${w.ws.id}/projects/OPN`))
				.body.following,
		).toBe(false);
	});

	it("a project the person cannot read answers like one that does not exist", async () => {
		const w = await boot();
		const bea = w.bea.client;
		for (const method of ["put", "delete"] as const) {
			const hidden = await bea[method]<ErrorBody>(
				`/projects/${w.secret.id}/subscription`,
			);
			const ghost = await bea[method]<ErrorBody>(
				"/projects/does-not-exist/subscription",
			);
			expect(hidden.status).toBe(404);
			expect(hidden.body).toEqual(ghost.body);
		}
	});
});
