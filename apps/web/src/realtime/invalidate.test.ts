import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBatcher, invalidateFor } from "./invalidate";

const WS = "w1";
const base = { workspaceId: WS, actorId: "u1", at: 1 };
const task = (
	op: "created" | "updated" | "moved" | "deleted" | "restored",
	taskId = "t1",
): LiveEvent => ({
	type: "task",
	op,
	projectId: "p1",
	taskId,
	ref: "PUL-1",
	...base,
});

/** One cached query for every kind of key a screen uses; the test says which an event marks stale. */
const KEYS: Record<string, readonly unknown[]> = {
	searchP1: ["projects", "p1", "tasks", "search", "list", {}],
	countsP1: ["projects", "p1", "tasks", "search", "counts", {}],
	searchP2: ["projects", "p2", "tasks", "search", "list", {}],
	searchWs: ["workspaces", WS, "tasks-search", "list", {}],
	countsWs: ["workspaces", WS, "tasks-search", "counts", {}],
	detailT1: ["tasks", "t1"],
	activityT1: ["tasks", "t1", "activity"],
	detailT2: ["tasks", "t2"],
	byRefT1: ["workspaces", WS, "tasks", "PUL-1"],
	byRefOther: ["workspaces", WS, "tasks", "PUL-9"],
	projectList: ["workspaces", WS, "projects", "list", false],
	projectDetail: ["workspaces", WS, "projects", "detail", "PUL"],
	accessP1: ["projects", "p1", "access"],
	peopleP1: ["projects", "p1", "people"],
	peopleP2: ["projects", "p2", "people"],
	labels: ["workspaces", WS, "labels"],
	views: ["workspaces", WS, "views", null],
	members: ["workspaces", WS, "members"],
	teams: ["workspaces", WS, "teams"],
	invitations: ["workspaces", WS, "invitations"],
	me: ["me"],
	inbox: ["workspaces", WS, "inbox", "list"],
	inboxCount: ["workspaces", WS, "inbox", "unread"],
	instance: ["instance"],
};

function stale(event: LiveEvent): string[] {
	const qc = new QueryClient();
	for (const [name, key] of Object.entries(KEYS)) qc.setQueryData(key, name);
	invalidateFor(qc, event);
	return Object.entries(KEYS)
		.filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
		.map(([name]) => name)
		.sort();
}

const TASK_DETAILS = [
	"detailT1",
	"activityT1",
	"detailT2",
	"byRefT1",
	"byRefOther",
];
const ALL_SEARCH = ["searchP1", "countsP1", "searchP2", "searchWs", "countsWs"];

describe("invalidateFor: what each event marks stale", () => {
	it.each(["created", "updated", "moved", "deleted", "restored"] as const)(
		"task %s: the searches of its project and workspace, the task itself, the status totals",
		(op) => {
			expect(stale(task(op))).toEqual(
				[
					"searchP1",
					"countsP1",
					"searchWs",
					"countsWs",
					"detailT1",
					"activityT1",
					"byRefT1",
					"projectDetail",
				].sort(),
			);
		},
	);

	it("comments: the task by id (and its activity) and by reference, nothing else", () => {
		expect(
			stale({
				type: "comments",
				projectId: "p1",
				taskId: "t1",
				ref: "PUL-1",
				...base,
			}),
		).toEqual(["activityT1", "byRefT1", "detailT1"]);
	});

	const project = (
		op: Extract<LiveEvent, { type: "project" }>["op"],
	): LiveEvent => ({
		type: "project",
		op,
		projectId: "p1",
		...base,
	});
	it("project created: the lists of projects (sidebar) only", () => {
		expect(stale(project("created"))).toEqual(["projectDetail", "projectList"]);
	});
	it("project archived / unarchived: lists and details of projects and the searches of the project", () => {
		const expected = [
			"projectDetail",
			"projectList",
			"searchP1",
			"countsP1",
			"searchWs",
			"countsWs",
		].sort();
		expect(stale(project("archived"))).toEqual(expected);
		expect(stale(project("unarchived"))).toEqual(expected);
	});
	it("project updated / statuses: also every task detail (references and statuses shown there)", () => {
		const expected = [
			"projectDetail",
			"projectList",
			"searchP1",
			"countsP1",
			"searchWs",
			"countsWs",
			...TASK_DETAILS,
		].sort();
		expect(stale(project("updated"))).toEqual(expected);
		expect(stale(project("statuses"))).toEqual(expected);
	});
	it("project access: also who can see it", () => {
		expect(stale(project("access"))).toEqual(
			[
				"projectDetail",
				"projectList",
				"searchP1",
				"countsP1",
				"searchWs",
				"countsWs",
				"accessP1",
				"peopleP1",
				...TASK_DETAILS,
			].sort(),
		);
	});

	it("labels: the labels, every search and count, every task detail (a large delete is one event)", () => {
		expect(stale({ type: "labels", projectId: null, ...base })).toEqual(
			["labels", ...ALL_SEARCH, ...TASK_DETAILS].sort(),
		);
	});
	it("views: the saved views", () => {
		expect(stale({ type: "views", projectId: null, ...base })).toEqual([
			"views",
		]);
	});
	it("members: members, teams, invitations, me, people of every project, project lists", () => {
		expect(stale({ type: "members", ...base })).toEqual(
			[
				"members",
				"teams",
				"invitations",
				"me",
				"peopleP1",
				"peopleP2",
				"projectList",
				"projectDetail",
			].sort(),
		);
	});
	it("notification: the inbox, list and number", () => {
		expect(stale({ type: "notification", workspaceId: WS, unread: 2 })).toEqual(
			["inbox", "inboxCount"],
		);
	});
	it("presence: nothing (the screens that show it listen)", () => {
		expect(
			stale({
				type: "presence",
				scope: { projectId: "p1" },
				people: [{ userId: "u1", since: 1 }],
			}),
		).toEqual([]);
	});
});

describe("batching by key", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	function run() {
		const qc = new QueryClient();
		const spy = vi.spyOn(qc, "invalidateQueries");
		return { qc, spy, batcher: createBatcher(qc) };
	}

	it("5 events of the same task within 100 ms are one refresh, 150 ms after the first", () => {
		const { spy, batcher } = run();
		batcher.push(task("updated"));
		for (let i = 0; i < 4; i++) {
			vi.advanceTimersByTime(25);
			batcher.push(task(i % 2 ? "moved" : "updated"));
		}
		expect(spy).not.toHaveBeenCalled();
		vi.advanceTimersByTime(50);
		const once = spy.mock.calls.length;
		expect(once).toBeGreaterThan(0);
		vi.advanceTimersByTime(1000);
		expect(spy.mock.calls.length).toBe(once);
	});

	it("another task, or another kind of event, has its own refresh; a later event starts a new one", () => {
		const { spy, batcher } = run();
		batcher.push(task("updated", "t1"));
		vi.advanceTimersByTime(150);
		const one = spy.mock.calls.length;
		batcher.push(task("updated", "t1"));
		batcher.push(task("updated", "t2"));
		vi.advanceTimersByTime(150);
		expect(spy.mock.calls.length).toBe(one * 3);
	});

	it("two events of one task for different projects (it moved) refresh both projects", () => {
		const qc = new QueryClient();
		const other = ["projects", "p9", "tasks", "search", "list", {}];
		qc.setQueryData(KEYS.searchP1 as unknown[], 1);
		qc.setQueryData(other, 1);
		const batcher = createBatcher(qc);
		batcher.push(task("moved"));
		batcher.push({
			...(task("moved") as Extract<LiveEvent, { type: "task" }>),
			projectId: "p9",
		});
		vi.advanceTimersByTime(150);
		expect(qc.getQueryState(KEYS.searchP1 as unknown[])?.isInvalidated).toBe(
			true,
		);
		expect(qc.getQueryState(other)?.isInvalidated).toBe(true);
	});

	it("presence is not refreshed and cancel drops what waits", () => {
		const { spy, batcher } = run();
		batcher.push({
			type: "presence",
			scope: { projectId: "p1" },
			people: [],
		});
		batcher.push(task("updated"));
		batcher.cancel();
		vi.advanceTimersByTime(1000);
		expect(spy).not.toHaveBeenCalled();
	});
});
