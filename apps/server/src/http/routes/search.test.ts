import {
	SearchTasksDTO as SearchSchema,
	type SearchTasksDTO,
	type TaskCountsDTO,
	TaskCountsDTO as TaskCountsSchema,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

const TODAY = "2026-11-13";
const sort = { field: "dueDate", dir: "asc" };
const searchBody = (extra: Record<string, unknown> = {}) => ({
	filter: { conditions: [] },
	sort,
	today: TODAY,
	...extra,
});
const countBody = (extra: Record<string, unknown> = {}) => ({
	filter: { conditions: [] },
	today: TODAY,
	groupBy: "project",
	...extra,
});

async function seed() {
	const w = await bootWork();
	for (const [title, dueDate] of [
		["One", "2026-11-01"],
		["Two", "2026-12-01"],
		["Three", undefined],
	] as const) {
		const r = await w.ana.post("/tasks", {
			projectId: w.open.id,
			title,
			...(dueDate ? { dueDate } : {}),
		});
		expect(r.status).toBe(201);
	}
	return w;
}

describe("POST /workspaces/:ws/tasks/search", () => {
	it("returns 200 with a SearchTasksDTO, by id or by slug", async () => {
		const { ana, ws, open } = await seed();
		for (const key of [ws.id, ws.slug]) {
			const res = await ana.post<SearchTasksDTO>(
				`/workspaces/${key}/tasks/search`,
				searchBody({ projectId: open.id }),
			);
			expect(res.status).toBe(200);
			SearchSchema.parse(res.body);
			expect(res.body.items.map((i) => i.title)).toEqual([
				"One",
				"Two",
				"Three",
			]);
			expect(res.body.total).toBe(3);
			expect(res.body.scopeTotal).toBe(3);
		}
		const all = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody(),
		);
		expect(all.body.total).toBe(4);
	});

	it("filters (overdue) and pages with a cursor", async () => {
		const { ana, ws, open } = await seed();
		const over = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody({
				projectId: open.id,
				filter: {
					conditions: [{ field: "due", op: "is", values: ["overdue"] }],
				},
			}),
		);
		expect(over.body.items.map((i) => i.title)).toEqual(["One"]);
		const p1 = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody({ projectId: open.id, limit: 2 }),
		);
		expect(p1.body.nextCursor).not.toBeNull();
		const p2 = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody({ projectId: open.id, limit: 2, cursor: p1.body.nextCursor }),
		);
		expect(p2.body.items.map((i) => i.title)).toEqual(["Three"]);
	});

	it("401 without a session", async () => {
		const { t, ws } = await seed();
		const res = await t
			.client()
			.post<ErrorBody>(`/workspaces/${ws.id}/tasks/search`, searchBody());
		expect(res.status).toBe(401);
		expect(res.body.error.code).toBe("unauthenticated");
	});

	it("422 names the failing field", async () => {
		const { ana, ws } = await seed();
		const url = `/workspaces/${ws.id}/tasks/search`;
		const cases: [Record<string, unknown>, string][] = [
			[
				{
					filter: {
						conditions: [
							{ field: "priority", op: "is", values: ["very-high"] },
						],
					},
				},
				"filter.conditions.0.values.0",
			],
			[{ sort: { field: "nope", dir: "asc" } }, "sort.field"],
			[{ cursor: "zzz" }, "cursor"],
			[{ today: "13/11/2026" }, "today"],
		];
		for (const [extra, field] of cases) {
			const res = await ana.post<ErrorBody>(url, searchBody(extra));
			expect(res.status, field).toBe(422);
			expect(res.body.error.code).toBe("validation");
			expect(String(res.body.error.details?.field)).toContain(field);
		}
	});

	it("a workspace id the caller cannot see is 404", async () => {
		const { bea, ws } = await seed();
		const ok = await bea.client.post(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody(),
		);
		expect(ok.status).toBe(200);
		const none = await bea.client.post<ErrorBody>(
			`/workspaces/inventado/tasks/search`,
			searchBody(),
		);
		expect(none.status).toBe(404);
	});

	it("a filter naming a project the caller cannot read answers like an invented id", async () => {
		const { bea, ws, secret } = await seed();
		const url = `/workspaces/${ws.id}/tasks/search`;
		const hidden = await bea.client.post<SearchTasksDTO>(
			url,
			searchBody({
				filter: {
					conditions: [{ field: "project", op: "is", values: [secret.id] }],
				},
			}),
		);
		const invented = await bea.client.post<SearchTasksDTO>(
			url,
			searchBody({
				filter: {
					conditions: [{ field: "project", op: "is", values: ["inventado"] }],
				},
			}),
		);
		expect(hidden.status).toBe(200);
		expect(hidden.body.total).toBe(0);
		expect(hidden.body).toEqual(invented.body);
		expect(hidden.text).not.toContain("Classified");
	});

	it("a restricted project's tasks never show up for a member without access", async () => {
		const { bea, ws } = await seed();
		const res = await bea.client.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody(),
		);
		expect(res.body.items.map((i) => i.title)).not.toContain("Classified");
		expect(res.body.scopeTotal).toBe(3);
	});
});

describe("the path and the origin rule the new routes", () => {
	it("a workspaceId in the body never beats the path", async () => {
		const { ana, ws, open } = await seed();
		for (const [tail, extra] of [
			["search", searchBody({ projectId: open.id })],
			["counts", countBody()],
		] as const) {
			const plain = await ana.post<SearchTasksDTO>(
				`/workspaces/${ws.id}/tasks/${tail}`,
				extra,
			);
			const forged = await ana.post<SearchTasksDTO>(
				`/workspaces/${ws.id}/tasks/${tail}`,
				{ ...extra, workspaceId: "other-space" },
			);
			expect(forged.status, tail).toBe(200);
			expect(forged.body, tail).toEqual(plain.body);
		}
	});

	it("an invalid body is the same 422 for an existing and an invented workspace", async () => {
		const { ana, ws } = await seed();
		for (const tail of ["search", "counts"]) {
			const real = await ana.post<ErrorBody>(
				`/workspaces/${ws.id}/tasks/${tail}`,
				{ ...searchBody({ today: "13/11/2026" }), groupBy: "project" },
			);
			const invented = await ana.post<ErrorBody>(
				`/workspaces/inventado/tasks/${tail}`,
				{ ...searchBody({ today: "13/11/2026" }), groupBy: "project" },
			);
			expect(real.status, tail).toBe(422);
			expect(invented.body, tail).toEqual(real.body);
		}
	});

	it("a foreign Origin is refused on both routes", async () => {
		const { ana, ws } = await seed();
		for (const [tail, b] of [
			["search", searchBody()],
			["counts", countBody()],
		] as const) {
			const res = await ana.post<ErrorBody>(
				`/workspaces/${ws.id}/tasks/${tail}`,
				b,
				{ origin: "https://evil.example" },
			);
			expect(res.status, tail).toBe(403);
			expect(res.body.error.code).toBe("forbidden");
		}
	});
});

describe("POST /workspaces/:ws/tasks/counts", () => {
	it("returns 200 with a TaskCountsDTO", async () => {
		const { ana, ws, open } = await seed();
		const res = await ana.post<TaskCountsDTO>(
			`/workspaces/${ws.slug}/tasks/counts`,
			countBody(),
		);
		expect(res.status).toBe(200);
		TaskCountsSchema.parse(res.body);
		expect(res.body.total).toBe(4);
		expect(res.body.groups.find((g) => g.key === open.id)?.count).toBe(3);
		const byStatus = await ana.post<TaskCountsDTO>(
			`/workspaces/${ws.id}/tasks/counts`,
			countBody({ groupBy: "status", projectId: open.id }),
		);
		expect(byStatus.status).toBe(200);
		expect(byStatus.body.groups).toHaveLength(5);
	});

	it("401 without a session, 422 on a bad groupBy, 404 for an unknown workspace", async () => {
		const { t, ana, ws } = await seed();
		const anon = await t
			.client()
			.post<ErrorBody>(`/workspaces/${ws.id}/tasks/counts`, countBody());
		expect(anon.status).toBe(401);
		const bad = await ana.post<ErrorBody>(
			`/workspaces/${ws.id}/tasks/counts`,
			countBody({ groupBy: "none" }),
		);
		expect(bad.status).toBe(422);
		expect(String(bad.body.error.details?.field)).toContain("groupBy");
		const missing = await ana.post<ErrorBody>(
			`/workspaces/inventado/tasks/counts`,
			countBody(),
		);
		expect(missing.status).toBe(404);
	});

	it("a guest counting by project sees only the projects it can read", async () => {
		const { ana, gus, ws, open, secret } = await seed();
		await ana.put(`/projects/${open.id}/access`, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [gus.user.id],
		});
		const res = await gus.client.post<TaskCountsDTO>(
			`/workspaces/${ws.id}/tasks/counts`,
			countBody({ groupBy: "project" }),
		);
		expect(res.status).toBe(200);
		expect(res.body.groups.map((g) => g.key)).toEqual([open.id]);
		expect(res.body.total).toBe(3);
		expect(res.text).not.toContain(secret.id);
	});

	it("a project id the caller cannot read in the filter answers like an invented one", async () => {
		const { bea, ws, secret } = await seed();
		const url = `/workspaces/${ws.id}/tasks/counts`;
		const filter = (id: string) => ({
			conditions: [{ field: "project", op: "is", values: [id] }],
		});
		const hidden = await bea.client.post<TaskCountsDTO>(
			url,
			countBody({ filter: filter(secret.id) }),
		);
		const invented = await bea.client.post<TaskCountsDTO>(
			url,
			countBody({ filter: filter("inventado") }),
		);
		expect(hidden.status).toBe(200);
		expect(hidden.body.total).toBe(0);
		expect(hidden.body).toEqual(invented.body);
	});
});

describe("lanes over the API", () => {
	it("counts two levels, drills into two levels and rejects a bad pair", async () => {
		const { ana, ws, open } = await seed();
		const counts = await ana.post<TaskCountsDTO>(
			`/workspaces/${ws.id}/tasks/counts`,
			countBody({ projectId: open.id, groupBy: "owner", thenBy: "status" }),
		);
		expect(counts.status).toBe(200);
		TaskCountsSchema.parse(counts.body);
		expect(counts.body.groups).toHaveLength(1);
		expect(counts.body.groups[0]).toMatchObject({ key: null, count: 3 });
		expect(counts.body.groups[0]?.sub?.[0]?.count).toBe(3);
		const status = counts.body.groups[0]?.sub?.[0]?.key;
		const drill = await ana.post<SearchTasksDTO>(
			`/workspaces/${ws.id}/tasks/search`,
			searchBody({
				projectId: open.id,
				within: [
					{ field: "owner", key: null },
					{ field: "status", key: status },
				],
			}),
		);
		expect(drill.status).toBe(200);
		expect(drill.body.items).toHaveLength(3);
		const bad = await ana.post<ErrorBody>(
			`/workspaces/${ws.id}/tasks/counts`,
			countBody({ groupBy: "owner", thenBy: "owner" }),
		);
		expect(bad.status).toBe(422);
		expect(bad.body.error.code).toBe("validation");
	});
});
