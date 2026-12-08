import type {
	CreatedTokenDTO,
	CycleDetailDTO,
	CycleDTO,
	ProjectDetailDTO,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: { field?: string } };
};

async function boot() {
	const w = await bootWork();
	const on = await w.ana.patch<ProjectDetailDTO>(`/projects/${w.open.id}`, {
		cyclesEnabled: true,
		cycleWeeks: 3,
	});
	expect(on.status).toBe(200);
	const secretOn = await w.ana.patch(`/projects/${w.secret.id}`, {
		cyclesEnabled: true,
	});
	expect(secretOn.status).toBe(200);
	return w;
}

const make = (
	w: Awaited<ReturnType<typeof boot>>,
	body: object = { startDate: "2026-03-02", endDate: "2026-03-15" },
) => w.ana.post<CycleDTO>(`/projects/${w.open.id}/cycles`, body);

describe("project cycle settings", () => {
	it("PATCH accepts cyclesEnabled and cycleWeeks and rejects out-of-range weeks", async () => {
		const w = await bootWork();
		const ok = await w.ana.patch<unknown>(`/projects/${w.open.id}`, {
			cyclesEnabled: true,
			cycleWeeks: 4,
		});
		expect(ok.status).toBe(200);
		const detail = await w.ana.get<ProjectDetailDTO>(
			`/workspaces/${w.ws.slug}/projects/${w.open.key}`,
		);
		expect(detail.body.cyclesEnabled).toBe(true);
		expect(detail.body.cycleWeeks).toBe(4);
		for (const cycleWeeks of [0, 9, 1.5]) {
			const bad = await w.ana.patch<ErrorBody>(`/projects/${w.open.id}`, {
				cycleWeeks,
			});
			expect(bad.status).toBe(422);
		}
	});
});

describe("cycle routes", () => {
	it("creates, lists (open vs all), reads, edits, closes and deletes", async () => {
		const w = await boot();
		const created = await make(w, {
			name: "One",
			startDate: "2026-03-02",
			endDate: "2026-03-15",
		});
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({
			number: 1,
			name: "One",
			state: "upcoming",
		});

		const active = await w.ana.get<CycleDTO[]>(
			`/projects/${w.open.id}/cycles?today=2026-03-05`,
		);
		expect(active.body.map((c) => c.state)).toEqual(["active"]);

		const detail = await w.ana.get<CycleDetailDTO>(
			`/cycles/${created.body.id}?today=2026-03-20`,
		);
		expect(detail.status).toBe(200);
		expect(detail.body.state).toBe("ended");
		expect(detail.body.progress.percent).toBe(0);

		const edited = await w.ana.patch<CycleDTO>(
			`/cycles/${created.body.id}?today=2026-03-05`,
			{ name: "First" },
		);
		expect(edited.body.name).toBe("First");

		const closed = await w.ana.post<CycleDTO>(
			`/cycles/${created.body.id}/close?today=2026-03-20`,
		);
		expect(closed.status).toBe(200);
		expect(closed.body.state).toBe("closed");
		expect(closed.body.summary).not.toBeNull();
		expect(
			(
				await w.ana.post<ErrorBody>(
					`/cycles/${created.body.id}/close?today=2026-03-20`,
				)
			).status,
		).toBe(409);

		const open = await w.ana.get<CycleDTO[]>(
			`/projects/${w.open.id}/cycles?today=2026-03-20`,
		);
		expect(open.body.every((c) => c.id !== created.body.id)).toBe(true);
		const all = await w.ana.get<CycleDTO[]>(
			`/projects/${w.open.id}/cycles?include=all&today=2026-03-20`,
		);
		expect(all.body.map((c) => c.id)).toContain(created.body.id);

		const second = await w.ana.post<CycleDTO>(`/projects/${w.open.id}/cycles`, {
			startDate: "2026-06-01",
			endDate: "2026-06-14",
		});
		const del = await w.ana.delete(`/cycles/${second.body.id}`);
		expect(del.status).toBe(204);
		expect((await w.ana.get(`/cycles/${second.body.id}`)).status).toBe(404);
	});

	it("without ?today the server's own day is used (UTC in tests)", async () => {
		const w = await boot();
		const created = await make(w, {
			startDate: "2020-01-01",
			endDate: "2020-01-14",
		});
		const detail = await w.ana.get<CycleDetailDTO>(
			`/cycles/${created.body.id}`,
		);
		expect(detail.body.state).toBe("ended");
	});

	it("hostile ?today, ?include and bodies get the validation envelope", async () => {
		const w = await boot();
		const created = await make(w);
		const hostile = [
			"2026-02-30",
			"2026-13-01",
			"today",
			"",
			"2026-3-5",
			"2026-03-05T00:00:00Z",
			"%27%3B--",
		];
		for (const today of hostile) {
			for (const path of [
				`/projects/${w.open.id}/cycles?today=${today}`,
				`/cycles/${created.body.id}?today=${today}`,
			]) {
				const res = await w.ana.get<ErrorBody>(path);
				expect({ path, status: res.status }).toEqual({ path, status: 422 });
				expect(res.body.error.code).toBe("validation");
			}
			const post = await w.ana.post<ErrorBody>(
				`/cycles/${created.body.id}/close?today=${today}`,
			);
			expect(post.status).toBe(422);
		}
		const badInclude = await w.ana.get<ErrorBody>(
			`/projects/${w.open.id}/cycles?include=everything&today=2026-03-05`,
		);
		expect(badInclude.status).toBe(422);
		for (const body of [
			{ startDate: "2026-02-30" },
			{ endDate: "tomorrow" },
			{ startDate: "2026-03-10", endDate: "2026-03-01" },
			{ startDate: "2026-01-01", endDate: "2026-12-31" },
			{ name: 5 },
		]) {
			const res = await w.ana.post<ErrorBody>(
				`/projects/${w.open.id}/cycles`,
				body,
			);
			expect({ body, status: res.status }).toEqual({ body, status: 422 });
			expect(res.body.error.code).toBe("validation");
		}
		const clash = await make(w, {
			startDate: "2026-03-10",
			endDate: "2026-03-20",
		});
		expect(clash.status).toBe(409);
		expect(
			(await w.ana.patch<ErrorBody>(`/cycles/${created.body.id}`, {})).status,
		).toBe(422);
	});

	it("someone who cannot see the project gets 404 on every cycle route, writes included", async () => {
		const w = await boot();
		const mine = await w.ana.post<CycleDTO>(`/projects/${w.secret.id}/cycles`, {
			startDate: "2026-03-02",
			endDate: "2026-03-15",
		});
		expect(mine.status).toBe(201);
		const bea = w.bea.client;
		const rows: [string, string, object?][] = [
			["GET", `/projects/${w.secret.id}/cycles`],
			["POST", `/projects/${w.secret.id}/cycles`, { startDate: "2026-05-01" }],
			["GET", `/cycles/${mine.body.id}`],
			["PATCH", `/cycles/${mine.body.id}`, { name: "x" }],
			["DELETE", `/cycles/${mine.body.id}`],
			["POST", `/cycles/${mine.body.id}/close`],
		];
		for (const [method, path, body] of rows) {
			const res = await bea.request<ErrorBody>(method, path, body);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 404,
			});
		}
		expect((await bea.get("/cycles/does-not-exist")).status).toBe(404);
	});

	it("a guest with a project grant reads but cannot write (403); read tokens get 403 on writes", async () => {
		const w = await boot();
		const created = await make(w);
		await w.ana.put(`/projects/${w.open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [w.gus.user.id],
		});
		const gus = w.gus.client;
		expect((await gus.get(`/projects/${w.open.id}/cycles`)).status).toBe(200);
		expect((await gus.get(`/cycles/${created.body.id}`)).status).toBe(200);
		for (const [method, path, body] of [
			["POST", `/projects/${w.open.id}/cycles`, { startDate: "2026-06-01" }],
			["PATCH", `/cycles/${created.body.id}`, { name: "x" }],
			["DELETE", `/cycles/${created.body.id}`],
			["POST", `/cycles/${created.body.id}/close`],
		] as const) {
			const res = await gus.request<ErrorBody>(method, path, body);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
		}

		const tok = (
			await w.ana.post<CreatedTokenDTO>(`/workspaces/${w.ws.id}/tokens`, {
				name: "r",
				scope: "read",
				projectIds: null,
				expiresInDays: null,
			})
		).body.token;
		const anon = w.t.client({ origin: null });
		expect(
			(await anon.get(`/projects/${w.open.id}/cycles`, bearer(tok))).status,
		).toBe(200);
		for (const [method, path, body] of [
			["POST", `/projects/${w.open.id}/cycles`, { startDate: "2026-06-01" }],
			["PATCH", `/cycles/${created.body.id}`, { name: "x" }],
			["DELETE", `/cycles/${created.body.id}`],
			["POST", `/cycles/${created.body.id}/close`],
		] as const) {
			const res = await anon.request<ErrorBody>(
				method,
				path,
				body,
				bearer(tok),
			);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
		}
	});

	it("a write token manages cycles but never project settings", async () => {
		const w = await boot();
		const tok = (
			await w.ana.post<CreatedTokenDTO>(`/workspaces/${w.ws.id}/tokens`, {
				name: "w",
				scope: "write",
				projectIds: null,
				expiresInDays: null,
			})
		).body.token;
		const anon = w.t.client({ origin: null });
		const made = await anon.post<CycleDTO>(
			`/projects/${w.open.id}/cycles`,
			{ startDate: "2026-03-02", endDate: "2026-03-15" },
			bearer(tok),
		);
		expect(made.status).toBe(201);
		expect(
			(
				await anon.post(
					`/cycles/${made.body.id}/close?today=2026-03-20`,
					undefined,
					bearer(tok),
				)
			).status,
		).toBe(200);
		expect(
			(
				await anon.patch(
					`/projects/${w.open.id}`,
					{ cycleWeeks: 2 },
					bearer(tok),
				)
			).status,
		).toBe(403);
	});
});
