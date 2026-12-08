import { setProjectAccess } from "@cactusdeck/pulso-core";
import { NotificationPageDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootWork } from "../../testing/work";

type ErrorBody = {
	error: { code: string; message: string; details?: Record<string, unknown> };
};

/** Ana assigns three tasks to Bea in the open project. */
async function seed() {
	const w = await bootWork();
	for (const title of ["One", "Two", "Three"]) {
		const r = await w.ana.post("/tasks", {
			projectId: w.open.id,
			title,
			assigneeIds: [w.bea.user.id],
		});
		expect(r.status).toBe(201);
	}
	return w;
}

describe("GET /workspaces/:ws/notifications", () => {
	it("returns 200 with a NotificationPageDTO, by id or slug, and pages with a cursor", async () => {
		const { bea, ws } = await seed();
		for (const key of [ws.id, ws.slug]) {
			const res = await bea.client.get(`/workspaces/${key}/notifications`);
			expect(res.status).toBe(200);
			const page = NotificationPageDTO.parse(res.body);
			expect(page.items.map((i) => i.task?.title)).toEqual([
				"Three",
				"Two",
				"One",
			]);
			expect(page.unread).toBe(3);
			expect(page.nextCursor).toBeNull();
		}
		const first = await bea.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications?limit=2`,
		);
		const page1 = NotificationPageDTO.parse(first.body);
		expect(page1.items).toHaveLength(2);
		expect(page1.nextCursor).not.toBeNull();
		const second = await bea.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications?limit=2&cursor=${page1.nextCursor}`,
		);
		expect(second.body.items.map((i) => i.task?.title)).toEqual(["One"]);
	});

	it("filters the unread ones with ?unread=1", async () => {
		const { bea, ws } = await seed();
		const [first] = (
			await bea.client.get<NotificationPageDTO>(
				`/workspaces/${ws.id}/notifications`,
			)
		).body.items;
		await bea.client.post(`/workspaces/${ws.id}/notifications/read`, {
			ids: [first?.id],
		});
		const res = await bea.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications?unread=1`,
		);
		expect(res.body.items).toHaveLength(2);
		expect(res.body.items.every((i) => i.readAt === null)).toBe(true);
	});

	it("answers 401 without a session and 404 for someone outside the workspace", async () => {
		const { t, ana, ws } = await seed();
		const anon = await t
			.client()
			.get<ErrorBody>(`/workspaces/${ws.id}/notifications`);
		expect(anon.status).toBe(401);
		await ana.post("/workspaces", { name: "Other Space" });
		const outsider = await t.addMember({
			workspace: "other-space",
			inviterId: (await ana.get<{ user: { id: string } }>("/auth/me")).body.user
				.id,
			email: "carlos@example.com",
		});
		for (const path of ["", "/unread"]) {
			const res = await outsider.client.get<ErrorBody>(
				`/workspaces/${ws.slug}/notifications${path}`,
			);
			expect(res.status).toBe(404);
		}
		const mark = await outsider.client.post<ErrorBody>(
			`/workspaces/${ws.slug}/notifications/read`,
			{ all: true },
		);
		expect(mark.status).toBe(404);
		const nowhere = await ana.get(`/workspaces/does-not-exist/notifications`);
		expect(nowhere.status).toBe(404);
	});

	it("answers 422 with details.field for a bad query", async () => {
		const { bea, ws } = await seed();
		for (const [query, field] of [
			["limit=0", "limit"],
			["limit=abc", "limit"],
			["unread=maybe", "unread"],
		] as const) {
			const res = await bea.client.get<ErrorBody>(
				`/workspaces/${ws.id}/notifications?${query}`,
			);
			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe("validation");
			expect(res.body.error.details?.field).toBe(field);
		}
	});

	it("a guest sees only their own notices, and nothing of a project whose grant was withdrawn", async () => {
		const { t, ana, admin, gus, ws, open } = await seed();
		const grant = (memberIds: string[]) =>
			setProjectAccess(t.ctx, admin, open.id, {
				visibility: "restricted",
				teamIds: [],
				memberIds,
			});
		await grant([gus.user.id]);
		const task = await ana.post<{ id: string }>("/tasks", {
			projectId: open.id,
			title: "For Gus",
		});
		const made = await ana.post(`/tasks/${task.body.id}/comments`, {
			body: `Hello <@${gus.user.id}>`,
		});
		expect(made.status).toBe(201);
		const own = await gus.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications`,
		);
		expect(own.status).toBe(200);
		expect(own.body.items.map((i) => i.task?.title)).toEqual(["For Gus"]);
		expect(own.body.unread).toBe(1);
		expect(own.text).not.toContain("One");

		await grant([]);
		const after = await gus.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications`,
		);
		expect(after.status).toBe(200);
		expect(after.text).not.toContain("For Gus");
		expect(after.body.unread).toBe(0);
		expect(
			(await gus.client.get(`/workspaces/${ws.id}/notifications/unread`)).body,
		).toEqual({ unread: 0 });
	});
});

describe("GET /workspaces/:ws/notifications/unread", () => {
	it("returns the number", async () => {
		const { bea, ana, ws } = await seed();
		const res = await bea.client.get<{ unread: number }>(
			`/workspaces/${ws.id}/notifications/unread`,
		);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ unread: 3 });
		expect(
			(await ana.get(`/workspaces/${ws.id}/notifications/unread`)).body,
		).toEqual({ unread: 0 });
	});

	it("answers 401 without a session", async () => {
		const { t, ws } = await seed();
		const res = await t
			.client()
			.get(`/workspaces/${ws.id}/notifications/unread`);
		expect(res.status).toBe(401);
	});
});

describe("POST /workspaces/:ws/notifications/read", () => {
	it("marks some or all as read and answers the new number", async () => {
		const { bea, ws } = await seed();
		const page = await bea.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications`,
		);
		const some = await bea.client.post<{ unread: number }>(
			`/workspaces/${ws.id}/notifications/read`,
			{ ids: [page.body.items[0]?.id] },
		);
		expect(some.status).toBe(200);
		expect(some.body).toEqual({ unread: 2 });
		const all = await bea.client.post(
			`/workspaces/${ws.id}/notifications/read`,
			{
				all: true,
			},
		);
		expect(all.body).toEqual({ unread: 0 });
		const after = await bea.client.get(
			`/workspaces/${ws.id}/notifications/unread`,
		);
		expect(after.body).toEqual({ unread: 0 });
	});

	it("ignores ids of other people and answers 422 with details.field for a bad body", async () => {
		const { ana, bea, ws } = await seed();
		const page = await bea.client.get<NotificationPageDTO>(
			`/workspaces/${ws.id}/notifications`,
		);
		const other = await ana.post(`/workspaces/${ws.id}/notifications/read`, {
			ids: [page.body.items[0]?.id],
		});
		expect(other.body).toEqual({ unread: 0 });
		expect(
			(await bea.client.get(`/workspaces/${ws.id}/notifications/unread`)).body,
		).toEqual({ unread: 3 });

		for (const body of [{ ids: "x" }, { ids: [] }, { all: false }, {}]) {
			const res = await bea.client.post<ErrorBody>(
				`/workspaces/${ws.id}/notifications/read`,
				body,
			);
			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe("validation");
			expect(typeof res.body.error.details?.field).toBe("string");
		}
	});

	it("answers 401 without a session and refuses a foreign Origin", async () => {
		const { t, bea, ws } = await seed();
		expect(
			(
				await t
					.client()
					.post(`/workspaces/${ws.id}/notifications/read`, { all: true })
			).status,
		).toBe(401);
		const res = await bea.client.post(
			`/workspaces/${ws.id}/notifications/read`,
			{ all: true },
			{ origin: "https://evil.example" },
		);
		expect(res.status).toBe(403);
	});
});
