import type { CreatedTokenDTO, MilestoneDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bearer } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; message: string } };

describe("milestone routes", () => {
	it("creates, lists (open vs all), reads, edits, closes, reopens and deletes", async () => {
		const { ana, ws } = await bootWork();
		const base = `/workspaces/${ws.slug}/milestones`;
		const created = await ana.post<MilestoneDTO>(base, {
			name: "Beta",
			description: "Primera beta",
			targetDate: "2026-09-01",
		});
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({
			name: "Beta",
			targetDate: "2026-09-01",
			closedAt: null,
		});

		expect((await ana.get<MilestoneDTO[]>(base)).body).toHaveLength(1);
		const got = await ana.get<MilestoneDTO>(`/milestones/${created.body.id}`);
		expect(got.body.progress.percent).toBe(0);

		const edited = await ana.patch<MilestoneDTO>(
			`/milestones/${created.body.id}`,
			{
				name: "Beta 2",
				targetDate: null,
			},
		);
		expect(edited.body).toMatchObject({ name: "Beta 2", targetDate: null });

		const closed = await ana.patch<MilestoneDTO>(
			`/milestones/${created.body.id}`,
			{ closed: true },
		);
		expect(closed.body.closedAt).not.toBeNull();
		expect((await ana.get<MilestoneDTO[]>(base)).body).toHaveLength(0);
		expect(
			(await ana.get<MilestoneDTO[]>(`${base}?include=all`)).body,
		).toHaveLength(1);
		const reopened = await ana.patch<MilestoneDTO>(
			`/milestones/${created.body.id}`,
			{ closed: false },
		);
		expect(reopened.body.closedAt).toBeNull();

		expect((await ana.delete(`/milestones/${created.body.id}`)).status).toBe(
			204,
		);
		expect((await ana.get(`/milestones/${created.body.id}`)).status).toBe(404);
	});

	it("members write too; duplicate names are 409; hostile input gets the validation envelope", async () => {
		const { ana, bea, ws } = await bootWork();
		const base = `/workspaces/${ws.slug}/milestones`;
		expect((await bea.client.post(base, { name: "Uno" })).status).toBe(201);
		const dup = await ana.post<ErrorBody>(base, { name: "uno" });
		expect(dup.status).toBe(409);
		for (const body of [
			{},
			{ name: "" },
			{ name: "x".repeat(81) },
			{ name: "Ok", targetDate: "2026-02-30" },
			{ name: "Ok", targetDate: "pronto" },
			{ name: "Ok", description: "d".repeat(2001) },
		]) {
			const res = await ana.post<ErrorBody>(base, body);
			expect({ body, status: res.status }).toEqual({ body, status: 422 });
			expect(res.body.error.code).toBe("validation");
		}
		expect((await ana.get<ErrorBody>(`${base}?include=otro`)).status).toBe(422);
		const made = await ana.post<MilestoneDTO>(base, { name: "Dos" });
		expect(
			(await ana.patch<ErrorBody>(`/milestones/${made.body.id}`, {})).status,
		).toBe(422);
	});

	it("a guest gets 404 on every milestone route (permission before existence)", async () => {
		const { ana, gus, ws } = await bootWork();
		const base = `/workspaces/${ws.slug}/milestones`;
		const made = await ana.post<MilestoneDTO>(base, { name: "Beta" });
		const rows: [string, string, object?][] = [
			["GET", base],
			["POST", base, { name: "Otro" }],
			["GET", `/milestones/${made.body.id}`],
			["PATCH", `/milestones/${made.body.id}`, { name: "x" }],
			["DELETE", `/milestones/${made.body.id}`],
			["GET", "/milestones/no-existe"],
			["PATCH", "/milestones/no-existe", { name: "x" }],
		];
		const bodies: unknown[] = [];
		for (const [method, path, body] of rows) {
			const res = await gus.client.request<ErrorBody>(method, path, body);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 404,
			});
			bodies.push(res.body.error.code);
		}
		expect(new Set(bodies)).toEqual(new Set(["not_found"]));
		expect((await ana.get(`/milestones/${made.body.id}`)).status).toBe(200);
	});

	it("read tokens read and get 403 on writes; write tokens write", async () => {
		const { ana, ws, t } = await bootWork();
		const base = `/workspaces/${ws.slug}/milestones`;
		const made = await ana.post<MilestoneDTO>(base, { name: "Beta" });
		const mk = async (scope: "read" | "write") =>
			(
				await ana.post<CreatedTokenDTO>(`/workspaces/${ws.id}/tokens`, {
					name: scope,
					scope,
					projectIds: null,
					expiresInDays: null,
				})
			).body.token;
		const read = await mk("read");
		const write = await mk("write");
		const anon = t.client({ origin: null });
		expect((await anon.get(base, bearer(read))).status).toBe(200);
		expect(
			(await anon.get(`/milestones/${made.body.id}`, bearer(read))).status,
		).toBe(200);
		for (const [method, path, body] of [
			["POST", base, { name: "Otro" }],
			["PATCH", `/milestones/${made.body.id}`, { name: "x" }],
			["DELETE", `/milestones/${made.body.id}`],
		] as const) {
			const res = await anon.request<ErrorBody>(
				method,
				path,
				body,
				bearer(read),
			);
			expect({ method, path, status: res.status }).toEqual({
				method,
				path,
				status: 403,
			});
		}
		expect(
			(await anon.post(base, { name: "Otro" }, bearer(write))).status,
		).toBe(201);
	});
});
