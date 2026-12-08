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
			description: "First beta",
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
		expect((await bea.client.post(base, { name: "One" })).status).toBe(201);
		const dup = await ana.post<ErrorBody>(base, { name: "one" });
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
		expect((await ana.get<ErrorBody>(`${base}?include=other`)).status).toBe(
			422,
		);
		const made = await ana.post<MilestoneDTO>(base, { name: "Two" });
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
			["POST", base, { name: "Other" }],
			["GET", `/milestones/${made.body.id}`],
			["PATCH", `/milestones/${made.body.id}`, { name: "x" }],
			["DELETE", `/milestones/${made.body.id}`],
			["GET", "/milestones/does-not-exist"],
			["PATCH", "/milestones/does-not-exist", { name: "x" }],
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

	it("a stranger and a token of another workspace cannot tell a real slug from an invented one", async () => {
		const { ana, admin, ws, t } = await bootWork();
		const real = `/workspaces/${ws.slug}/milestones`;
		const fake = "/workspaces/no-such-slug/milestones";
		const made = await ana.post<MilestoneDTO>(real, { name: "Beta" });
		const other = await ana.post<{ id: string }>("/workspaces", {
			name: "Other space",
		});
		const stranger = await t.addMember({
			workspace: other.body.id,
			inviterId: admin.userId,
			email: "sam@example.com",
		});
		const foreign = (
			await ana.post<CreatedTokenDTO>(`/workspaces/${other.body.id}/tokens`, {
				name: "other",
				scope: "write",
				projectIds: null,
				expiresInDays: null,
			})
		).body.token;
		const anon = t.client({ origin: null });
		const callers = [
			(m: string, p: string, b?: object) =>
				stranger.client.request<ErrorBody>(m, p, b),
			(m: string, p: string, b?: object) =>
				anon.request<ErrorBody>(m, p, b, bearer(foreign)),
		];
		for (const call of callers) {
			const seen: { status: number; code: string; message: string }[] = [];
			for (const [method, path, body] of [
				["GET", real],
				["GET", fake],
				["POST", real, { name: "X" }],
				["POST", fake, { name: "X" }],
				["GET", `/milestones/${made.body.id}`],
				["GET", "/milestones/does-not-exist"],
			] as const) {
				const res = await call(method, path, body);
				seen.push({
					status: res.status,
					code: res.body.error.code,
					message: res.body.error.message,
				});
			}
			expect(seen[0]).toEqual(seen[1]);
			expect(seen[2]).toEqual(seen[3]);
			expect(seen[0]).toMatchObject({ status: 404, code: "not_found" });
			expect(seen[4]).toEqual(seen[5]);
		}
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
			["POST", base, { name: "Other" }],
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
			(await anon.post(base, { name: "Other" }, bearer(write))).status,
		).toBe(201);
	});
});
