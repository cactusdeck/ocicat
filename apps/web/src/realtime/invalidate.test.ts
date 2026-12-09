import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	resetExtensionsForTests,
	settleExtension,
} from "../extensions/registry";
import {
	createBatcher,
	eventKey,
	holdProject,
	invalidateAll,
	invalidateFor,
	MAX_HOLD_MS,
	MAX_REFRESH_WAIT_MS,
} from "./invalidate";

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
	epicsP1: ["projects", "p1", "epics"],
	epicsP2: ["projects", "p2", "epics"],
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
	fieldsP1: ["projects", "p1", "fields"],
	fieldsP2: ["projects", "p2", "fields"],
	templatesP1: ["projects", "p1", "templates"],
	templatesP2: ["projects", "p2", "templates"],
	cyclesListP1: ["projects", "p1", "cycles", "list", {}],
	cyclesDetailP1: ["projects", "p1", "cycles", "detail", "cy1", {}],
	cyclesListP2: ["projects", "p2", "cycles", "list", {}],
	milestones: ["workspaces", WS, "milestones", "list", {}],
	roadmap: ["workspaces", WS, "roadmap"],
	peopleP1: ["projects", "p1", "people"],
	peopleP2: ["projects", "p2", "people"],
	labels: ["workspaces", WS, "labels"],
	views: ["workspaces", WS, "views", null],
	members: ["workspaces", WS, "members"],
	teams: ["workspaces", WS, "teams"],
	invitations: ["workspaces", WS, "invitations"],
	me: ["me"],
	inbox: ["workspaces", WS, "inbox", "list"],
	inboxCount: ["workspaces", WS, "inbox-unread"],
	mcpConnections: ["workspaces", WS, "mcp-connections"],
	agentSessions: ["workspaces", WS, "agent-sessions"],
	instance: ["instance"],
	pulsoJson: ["pulso-json"],
	themeWs: ["workspaces", WS, "theme"],
	importList: ["workspaces", WS, "imports"],
	importI1: ["imports", "i1"],
	importI2: ["imports", "i2"],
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
const ALL_SEARCH = [
	"searchP1",
	"countsP1",
	"epicsP1",
	"epicsP2",
	"searchP2",
	"searchWs",
	"countsWs",
];

describe("invalidateFor: what each event marks stale", () => {
	const TASK_BASE = [
		"searchP1",
		"countsP1",
		"searchWs",
		"countsWs",
		"epicsP1",
		"detailT1",
		"activityT1",
		"byRefT1",
		"projectDetail",
		"agentSessions",
		// The progress of a cycle counts the tasks.
		"cyclesDetailP1",
		// The progress of a milestone counts the tasks.
		"milestones",
		// ...and so do the bars of the roadmap.
		"roadmap",
	];
	it.each([
		["created", []],
		["moved", []],
		// A title that changed shows in the inbox list; a task that is gone or back changes the number too.
		["updated", ["inbox"]],
		// ...and a task in the trash may be an epic: every cached task detail is asked for again.
		["deleted", ["inbox", "inboxCount", "detailT2", "byRefOther"]],
		["restored", ["inbox", "inboxCount", "detailT2", "byRefOther"]],
	] as const)(
		"task %s: the searches of its project and workspace, the task itself, the status totals, and %j more",
		(op, inbox) => {
			expect(stale(task(op))).toEqual([...TASK_BASE, ...inbox].sort());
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
			"roadmap",
			"searchP1",
			"countsP1",
			"epicsP1",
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
			"roadmap",
			"searchP1",
			"countsP1",
			"epicsP1",
			"searchWs",
			"countsWs",
			...TASK_DETAILS,
		].sort();
		expect(stale(project("updated"))).toEqual(expected);
		expect(stale(project("statuses"))).toEqual(expected);
	});
	it("project fields: also the field list of that project (and nothing of another one)", () => {
		expect(stale(project("fields"))).toEqual(
			[
				"projectDetail",
				"projectList",
				"roadmap",
				"searchP1",
				"countsP1",
				"epicsP1",
				"searchWs",
				"countsWs",
				"fieldsP1",
				"templatesP1",
				...TASK_DETAILS,
			].sort(),
		);
	});
	it("project templates: the template list of that project and nothing else", () => {
		expect(stale(project("templates"))).toEqual(["templatesP1"]);
	});
	it("project cycles: the cycles of that project, every search and count, and every task detail", () => {
		expect(stale(project("cycles"))).toEqual(
			[
				"cyclesListP1",
				"cyclesDetailP1",
				"searchP1",
				"countsP1",
				"epicsP1",
				"searchWs",
				"countsWs",
				...TASK_DETAILS,
			].sort(),
		);
	});
	it("project access: also who can see it and what the inbox shows", () => {
		expect(stale(project("access"))).toEqual(
			[
				"projectDetail",
				"projectList",
				"roadmap",
				"searchP1",
				"countsP1",
				"epicsP1",
				"searchWs",
				"countsWs",
				"accessP1",
				"peopleP1",
				"templatesP1",
				"inbox",
				"inboxCount",
				...TASK_DETAILS,
			].sort(),
		);
	});

	it("labels: the labels, every search and count, every task detail (a large delete is one event)", () => {
		expect(stale({ type: "labels", projectId: null, ...base })).toEqual(
			[
				"labels",
				"templatesP1",
				"templatesP2",
				...ALL_SEARCH,
				...TASK_DETAILS,
			].sort(),
		);
	});
	it("milestones: the milestones, every search and count, every task detail (a deleted one clears tasks of any project)", () => {
		expect(stale({ type: "milestones", projectId: null, ...base })).toEqual(
			["milestones", "roadmap", ...ALL_SEARCH, ...TASK_DETAILS].sort(),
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
				"roadmap",
				"teams",
				"invitations",
				"me",
				"peopleP1",
				"peopleP2",
				"templatesP1",
				"templatesP2",
				"projectList",
				"projectDetail",
				"inbox",
				"inboxCount",
			].sort(),
		);
	});
	it("notification: the inbox lists (the number comes in the event itself)", () => {
		expect(stale({ type: "notification", workspaceId: WS, unread: 2 })).toEqual(
			["inbox"],
		);
	});
	it("me: the person's own account (a verified email, in every tab)", () => {
		expect(stale({ type: "me", ...base })).toEqual(["me"]);
	});
	it("subscription of a task: that task's detail (by id; by reference below)", () => {
		expect(
			stale({ type: "subscription", projectId: "p1", taskId: "t1", ...base }),
		).toEqual(["activityT1", "detailT1"]);
	});
	it("subscription of a task: its copy read by reference, not other tasks", () => {
		const qc = new QueryClient();
		const byRef = ["workspaces", WS, "tasks", "PUL-1"];
		const other = ["workspaces", WS, "tasks", "PUL-9"];
		qc.setQueryData(byRef, { id: "t1" });
		qc.setQueryData(other, { id: "t9" });
		invalidateFor(qc, {
			type: "subscription",
			projectId: "p1",
			taskId: "t1",
			...base,
		});
		expect(qc.getQueryState(byRef)?.isInvalidated).toBe(true);
		expect(qc.getQueryState(other)?.isInvalidated).toBe(false);
	});
	it("subscription of a project: the project details", () => {
		expect(
			stale({ type: "subscription", projectId: "p1", taskId: null, ...base }),
		).toEqual(["projectDetail"]);
	});
	it('mcp: the recent MCP sessions ("Probar conexión")', () => {
		expect(stale({ type: "mcp", ...base })).toEqual(["mcpConnections"]);
	});
	it("theme: ocicat.json, the space's theme and the instance (its name shows on consent and sign-in)", () => {
		expect(
			stale({ type: "theme", workspaceId: WS, version: 2, at: 1 }),
		).toEqual(["instance", "pulsoJson", "themeWs"]);
	});
	it("import: the workspace's imports and that import, nothing else", () => {
		expect(
			stale({ type: "import", workspaceId: WS, importId: "i1", at: 1 }),
		).toEqual(["importI1", "importList"]);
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

	it("a module's events with other ids are other keys, also when an id holds a comma", () => {
		const ext = (ids: string[]): LiveEvent => ({
			type: "ext",
			ext: "sample",
			name: "notes",
			workspaceId: WS,
			ids,
			at: 1,
		});
		expect(eventKey(ext(["a,b"]))).not.toBe(eventKey(ext(["a", "b"])));
		expect(eventKey(ext(["a", "b"]))).toBe(eventKey(ext(["a", "b"])));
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

	it("progress of one import is one refresh per import", () => {
		const { spy, batcher } = run();
		const progress = (importId: string): LiveEvent => ({
			type: "import",
			workspaceId: WS,
			importId,
			at: 1,
		});
		batcher.push(progress("i1"));
		vi.advanceTimersByTime(150);
		const one = spy.mock.calls.length;
		expect(one).toBeGreaterThan(0);
		batcher.push(progress("i1"));
		batcher.push(progress("i1"));
		batcher.push(progress("i2"));
		vi.advanceTimersByTime(150);
		expect(spy.mock.calls.length).toBe(one * 3);
	});

	it.each([
		// A request at most per 150 ms wait (and the one before them).
		["fast", 50, 4],
		// A server slower than the wait: the next refresh waits for the one in flight.
		["slow", 400, 3],
	] as const)(
		"a burst about many projects asks a %s server for what is on screen a few times, and cancels none of it",
		async (_, answerMs, most) => {
			// «Mis tareas» open while an admin changes the access of 100 projects, 10 at a time: each
			// event refreshes the same workspace searches. One request per event, each cancelling the
			// last, is a new connection per request and a server answering searches nobody reads.
			const qc = new QueryClient();
			let asked = 0;
			let cancelled = 0;
			const observer = new QueryObserver(qc, {
				queryKey: KEYS.searchWs as unknown[],
				queryFn: ({ signal }) => {
					asked++;
					signal.addEventListener("abort", () => {
						cancelled++;
					});
					return new Promise((resolve) =>
						setTimeout(() => resolve(asked), answerMs),
					);
				},
			});
			const stop = observer.subscribe(() => {});
			await vi.advanceTimersByTimeAsync(answerMs + 10);
			expect(asked).toBe(1);
			const batcher = createBatcher(qc);
			const access = (projectId: string): LiveEvent => ({
				type: "project",
				op: "access",
				projectId,
				...base,
			});
			for (let from = 0; from < 100; from += 10) {
				for (let i = 0; i < 10; i++) batcher.push(access(`p${from + i}`));
				await vi.advanceTimersByTimeAsync(40);
			}
			await vi.advanceTimersByTimeAsync(3000);
			// 400 ms of events.
			expect(asked - 1).toBeGreaterThan(0);
			expect(asked - 1).toBeLessThanOrEqual(most);
			expect(cancelled).toBe(0);
			stop();
		},
	);

	/** An active query of `key` whose answer takes `answerMs`; counts what it was asked. */
	function onScreen(
		qc: QueryClient,
		key: readonly unknown[] | undefined,
		answerMs: number,
	) {
		const seen = { asked: 0, cancelled: 0 };
		const observer = new QueryObserver(qc, {
			queryKey: key as unknown[],
			queryFn: ({ signal }) => {
				seen.asked++;
				signal.addEventListener("abort", () => {
					seen.cancelled++;
				});
				return new Promise((resolve) =>
					setTimeout(() => resolve(seen.asked), answerMs),
				);
			},
		});
		const stop = observer.subscribe(() => {});
		return { seen, stop };
	}

	it("what comes while a refresh is in flight is asked for once it answers, not later", async () => {
		const qc = new QueryClient();
		const search = onScreen(qc, KEYS.searchWs, 1000);
		await vi.advanceTimersByTimeAsync(1000);
		const batcher = createBatcher(qc);
		batcher.push(task("updated", "t1"));
		// Asked at 150 ms; it answers 1 s later.
		await vi.advanceTimersByTimeAsync(300);
		batcher.push(task("updated", "t2"));
		await vi.advanceTimersByTimeAsync(990);
		expect(search.seen.asked).toBe(2);
		// The answer at 1150 ms, then the usual wait.
		await vi.advanceTimersByTimeAsync(20);
		expect(search.seen.asked).toBe(3);
		expect(search.seen.cancelled).toBe(0);
		search.stop();
	});

	it("an update and then a delete of the same task, both while a refresh is in flight, refresh what each one touches", async () => {
		const qc = new QueryClient();
		const search = onScreen(qc, KEYS.searchWs, 1000);
		const unread = onScreen(qc, KEYS.inboxCount, 10);
		await vi.advanceTimersByTimeAsync(1000);
		const batcher = createBatcher(qc);
		batcher.push(task("moved", "t9"));
		await vi.advanceTimersByTimeAsync(200);
		// In flight now: both wait for it.
		batcher.push(task("updated", "t1"));
		batcher.push(task("deleted", "t1"));
		await vi.advanceTimersByTimeAsync(2000);
		// Only the delete changes the unread number.
		expect(unread.seen.asked).toBe(2);
		search.stop();
		unread.stop();
	});

	it("two theme changes in one wait leave the stylesheet on the newer one", async () => {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = "/theme.css?v=1";
		document.head.append(link);
		try {
			const batcher = createBatcher(new QueryClient());
			const theme = (version: number): LiveEvent => ({
				type: "theme",
				workspaceId: WS,
				version,
				at: 1,
			});
			batcher.push(theme(2));
			batcher.push(theme(3));
			await vi.advanceTimersByTimeAsync(150);
			expect(link.getAttribute("href")).toBe("/theme.css?v=3");
		} finally {
			link.remove();
		}
	});

	it("a module's events of one wait are one refresh of what its invalidator marks", async () => {
		settleExtension({
			id: "sample",
			parts: {
				invalidate: (client, { ids }) => {
					void client.invalidateQueries({
						queryKey: ["ext", "sample", ids[0]],
					});
					void client.invalidateQueries({
						queryKey: ["ext", "sample", "list"],
					});
				},
			},
		});
		try {
			const qc = new QueryClient();
			const list = onScreen(qc, ["ext", "sample", "list"], 50);
			await vi.advanceTimersByTimeAsync(60);
			const batcher = createBatcher(qc);
			for (let i = 0; i < 10; i++)
				batcher.push({
					type: "ext",
					ext: "sample",
					name: "notes",
					workspaceId: WS,
					ids: [`n${i}`],
					at: 1,
				});
			await vi.advanceTimersByTimeAsync(1000);
			expect(list.seen.asked).toBe(2);
			expect(list.seen.cancelled).toBe(0);
			list.stop();
		} finally {
			resetExtensionsForTests();
		}
	});

	it("a refresh that never answers holds the next one back for 5 s at most", async () => {
		const qc = new QueryClient();
		let asked = 0;
		const observer = new QueryObserver(qc, {
			queryKey: KEYS.searchWs as unknown[],
			queryFn: () => {
				asked++;
				return asked === 1 ? Promise.resolve(asked) : new Promise(() => {});
			},
		});
		const stop = observer.subscribe(() => {});
		await vi.advanceTimersByTimeAsync(10);
		const batcher = createBatcher(qc);
		batcher.push(task("updated", "t1"));
		await vi.advanceTimersByTimeAsync(150);
		expect(asked).toBe(2);
		batcher.push(task("updated", "t2"));
		await vi.advanceTimersByTimeAsync(MAX_REFRESH_WAIT_MS - 200);
		expect(asked).toBe(2);
		await vi.advanceTimersByTimeAsync(400);
		expect(asked).toBe(3);
		stop();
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

describe("holding a project while the person works in it", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	function run() {
		const qc = new QueryClient();
		qc.setQueryData(KEYS.searchP1 as unknown[], 1);
		qc.setQueryData(KEYS.searchP2 as unknown[], 1);
		qc.setQueryData(KEYS.detailT1 as unknown[], 1);
		const spy = vi.spyOn(qc, "invalidateQueries");
		return { qc, spy, batcher: createBatcher(qc) };
	}
	const isStale = (qc: QueryClient, key: readonly unknown[]) =>
		qc.getQueryState(key)?.isInvalidated === true;
	const inP2 = (taskId: string): LiveEvent => ({
		...(task("moved", taskId) as Extract<LiveEvent, { type: "task" }>),
		projectId: "p2",
	});

	it("keeps the task events of that project waiting, until it ends, and lets other projects through", () => {
		const { qc, batcher } = run();
		const release = holdProject("p1");
		batcher.push(task("moved", "t1"));
		batcher.push(inP2("t9"));
		vi.advanceTimersByTime(MAX_HOLD_MS - 1000);
		expect(isStale(qc, KEYS.searchP1 as unknown[])).toBe(false);
		expect(isStale(qc, KEYS.detailT1 as unknown[])).toBe(false);
		expect(isStale(qc, KEYS.searchP2 as unknown[])).toBe(true);
		release();
	});

	it("applies what waited when the last hold ends, once per task, and not before", () => {
		const { qc, spy, batcher } = run();
		const first = holdProject("p1");
		const second = holdProject("p1");
		batcher.push(task("moved", "t1"));
		batcher.push(task("updated", "t2"));
		vi.advanceTimersByTime(150);
		first();
		expect(spy).not.toHaveBeenCalled();
		second();
		expect(isStale(qc, KEYS.searchP1 as unknown[])).toBe(true);
		expect(isStale(qc, KEYS.detailT1 as unknown[])).toBe(true);
		const once = spy.mock.calls.length;
		second();
		vi.advanceTimersByTime(1000);
		expect(spy.mock.calls.length).toBe(once);
	});

	it("an event that was not held keeps its old way, and a hold that finds nothing waiting does nothing", () => {
		const { spy, batcher } = run();
		holdProject("p1")();
		expect(spy).not.toHaveBeenCalled();
		batcher.push(task("moved"));
		vi.advanceTimersByTime(150);
		expect(spy).toHaveBeenCalled();
	});

	it("comments of a held task are not held: they never change a column", () => {
		const { qc, batcher } = run();
		const release = holdProject("p1");
		batcher.push({
			type: "comments",
			projectId: "p1",
			taskId: "t1",
			ref: "PUL-1",
			...base,
		});
		vi.advanceTimersByTime(150);
		expect(isStale(qc, KEYS.detailT1 as unknown[])).toBe(true);
		release();
	});

	it("a hold nobody releases lets go after 30 s and applies what waited", () => {
		const { qc, batcher } = run();
		holdProject("p1");
		batcher.push(task("moved", "t1"));
		vi.advanceTimersByTime(MAX_HOLD_MS - 1000);
		expect(isStale(qc, KEYS.searchP1 as unknown[])).toBe(false);
		vi.advanceTimersByTime(1500);
		expect(isStale(qc, KEYS.searchP1 as unknown[])).toBe(true);
		// Later events are not held any more.
		batcher.push(task("updated", "t2"));
		vi.advanceTimersByTime(150);
		expect(isStale(qc, KEYS.detailT1 as unknown[])).toBe(true);
	});
});

describe("asking everything again (reconnection, catch-up) while a project is held", () => {
	function world() {
		const qc = new QueryClient();
		for (const name of ["searchP1", "searchP2", "detailT1", "members", "me"])
			qc.setQueryData(KEYS[name] as unknown[], 1);
		return qc;
	}
	const isStale = (qc: QueryClient, name: string) =>
		qc.getQueryState(KEYS[name] as unknown[])?.isInvalidated === true;

	it("leaves the lists of the held project alone and asks for them once when it is let go", () => {
		const qc = world();
		const release = holdProject("p1");
		invalidateAll(qc);
		expect(isStale(qc, "searchP1")).toBe(false);
		expect(isStale(qc, "searchP2")).toBe(true);
		expect(isStale(qc, "detailT1")).toBe(true);
		expect(isStale(qc, "members")).toBe(true);
		release();
		expect(isStale(qc, "searchP1")).toBe(true);
	});

	it("takes a filter for what to leave out, and leaves a project that was not held to the plain rule", () => {
		const qc = world();
		invalidateAll(qc, (q) => q.queryKey[0] !== "me");
		expect(isStale(qc, "me")).toBe(false);
		expect(isStale(qc, "searchP1")).toBe(true);
	});

	it("a project that was never touched while held is not asked again on release", () => {
		const qc = world();
		holdProject("p1")();
		expect(isStale(qc, "searchP1")).toBe(false);
	});
});
