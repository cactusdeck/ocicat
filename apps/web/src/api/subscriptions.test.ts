import type { ProjectDetailDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { makeMember, makeTask, makeUser } from "../testing/fixtures";
import { installFakeApi } from "../testing/server";
import { ApiError, api } from "./client";

const fails = (promise: Promise<unknown>) =>
	promise.then(
		() => {
			throw new Error("expected a refusal");
		},
		(error: unknown) => {
			if (!(error instanceof ApiError)) throw error;
			return error;
		},
	);

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
/** Beto (a member) signed in; PUL-1 is Ana's, OPS-1 lives in a project restricted to a team he is not in. */
const seed = () =>
	installFakeApi({
		session: "u2",
		members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
		projects: [
			{
				id: "p1",
				workspaceId: "w1",
				key: "PUL",
				name: "Pulso",
				color: "green",
				icon: "rocket",
				description: "",
				visibility: "workspace",
				archivedAt: null,
				createdAt: 1_700_000_000_000,
			},
			{
				id: "p2",
				workspaceId: "w1",
				key: "OPS",
				name: "Operaciones",
				color: "blue",
				icon: "briefcase",
				description: "",
				visibility: "restricted",
				archivedAt: null,
				createdAt: 1_700_000_000_000,
			},
		],
		projectTeams: { p2: ["team-x"] },
		tasks: [
			makeTask({ number: 1 }),
			makeTask({
				id: "o1",
				ref: "OPS-1",
				projectId: "p2",
				statusId: "p2-s1",
			}),
		],
	});
const detail = async (ref: string) =>
	(await api<TaskDetailDTO>("GET", `/workspaces/w1/tasks/${ref}`)).following;

/** The fake answers these routes the way `apps/server/src/http/routes/subscriptions.ts` does. */
describe("the fake server's subscription routes", () => {
	it("PUT follows, DELETE mutes a task; the detail says so", async () => {
		const db = seed();
		expect(await detail("PUL-1")).toBe(false);
		expect(await api("PUT", "/tasks/t1/subscription")).toEqual({
			state: "following",
		});
		expect(await detail("PUL-1")).toBe(true);
		expect(await api("DELETE", "/tasks/t1/subscription")).toEqual({
			state: "muted",
		});
		expect(await detail("PUL-1")).toBe(false);
		expect(db.subscriptions).toEqual([
			{ userId: "u2", targetType: "task", targetId: "t1", state: "muted" },
		]);
	});

	it("unfollowing a project removes its row (`none`)", async () => {
		const db = seed();
		const project = () =>
			api<ProjectDetailDTO>("GET", "/workspaces/w1/projects/PUL");
		expect((await project()).following).toBe(false);
		expect(await api("PUT", "/projects/p1/subscription")).toEqual({
			state: "following",
		});
		expect((await project()).following).toBe(true);
		expect(await api("DELETE", "/projects/p1/subscription")).toEqual({
			state: "none",
		});
		expect((await project()).following).toBe(false);
		expect(db.subscriptions).toEqual([]);
	});

	it("what the person cannot read answers like what does not exist (404)", async () => {
		const db = seed();
		for (const method of ["PUT", "DELETE"] as const) {
			const hiddenTask = await fails(api(method, "/tasks/o1/subscription"));
			const ghostTask = await fails(
				api(method, "/tasks/no-existe/subscription"),
			);
			expect(hiddenTask.status).toBe(404);
			expect([hiddenTask.code, hiddenTask.message]).toEqual([
				ghostTask.code,
				ghostTask.message,
			]);
			const hidden = await fails(api(method, "/projects/p2/subscription"));
			const ghost = await fails(
				api(method, "/projects/no-existe/subscription"),
			);
			expect(hidden.status).toBe(404);
			expect([hidden.code, hidden.message]).toEqual([
				ghost.code,
				ghost.message,
			]);
		}
		expect(db.subscriptions).toEqual([]);
	});

	it("401 without a session", async () => {
		const db = seed();
		db.session = null;
		const refused = await fails(api("PUT", "/tasks/t1/subscription"));
		expect(refused.status).toBe(401);
	});

	it("creator and assignees follow without a row; muting wins over that and over commenting", async () => {
		const db = seed();
		db.session = "u1";
		// Ana made the task: she follows it until she mutes it.
		expect(await detail("PUL-1")).toBe(true);
		await api("DELETE", "/tasks/t1/subscription");
		expect(await detail("PUL-1")).toBe(false);
		await api("POST", "/tasks/t1/comments", { body: "Sigo aquí" });
		expect(await detail("PUL-1")).toBe(false);
		// Beto comments on a task he does not follow: now he follows it.
		db.session = "u2";
		expect(await detail("PUL-1")).toBe(false);
		await api("POST", "/tasks/t1/comments", { body: "Lo miro" });
		expect(await detail("PUL-1")).toBe(true);
	});
});
