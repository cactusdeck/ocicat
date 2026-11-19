import type {
	ProjectDetailDTO,
	TaskDetailDTO,
	TaskFilter,
	TaskSummaryDTO,
	ViewConfig,
} from "@cactusdeck/pulso-shared";
import { useQueryClient } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Providers } from "../app/providers";
import type { Scope } from "../features/views/TaskScope";
import {
	makeLabel,
	makeProject,
	makeStatuses,
	makeTask,
	makeWorkspace,
} from "../testing/fixtures";
import { installFakeApi } from "../testing/server";
import { useDeleteLabel } from "./labels";
import {
	useSetProjectAccess,
	useSetProjectArchived,
	useUpdateProject,
	useUpdateStatus,
} from "./projects";
import {
	invalidateTaskSearch,
	searchKeys,
	todayLocal,
	useTaskCounts,
	useTaskSearch,
} from "./search";
import {
	useCreateTask,
	useDeleteTask,
	useMoveTask,
	useRestoreTask,
	useUpdateTask,
} from "./tasks";

const wrapper = ({ children }: { children: ReactNode }) => (
	<Providers>{children}</Providers>
);

const workspace = makeWorkspace();
const project: ProjectDetailDTO = {
	...makeProject(),
	statuses: makeStatuses("p1"),
	cyclesEnabled: false,
	cycleWeeks: 2,
	background: null,
	following: false,
};
const projectScope: Scope = {
	workspace,
	project,
	statuses: project.statuses,
	people: [],
	labels: [],
	projects: [project],
};
const workspaceScope: Scope = { ...projectScope };
delete workspaceScope.project;
const config: Pick<ViewConfig, "filter" | "sort"> = {
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
};

const detailOf = (task: TaskSummaryDTO): TaskDetailDTO => ({
	...task,
	description: "",
	createdBy: null,
	project: {
		id: "p1",
		key: "PUL",
		name: "Pulso",
		color: "green",
		icon: "rocket",
	},
	parent: null,
	epic: null,
	subtaskRefs: [],
	relations: [],
	hiddenRelationCount: 0,
	attachments: [],
	fields: {},
	following: false,
	links: [],
});

describe("searchKeys", () => {
	it("share one prefix per scope, list and counts below it", () => {
		expect(searchKeys.scope(projectScope)).toEqual([
			"projects",
			"p1",
			"tasks",
			"search",
		]);
		expect(searchKeys.scope(workspaceScope)).toEqual([
			"workspaces",
			"w1",
			"tasks-search",
		]);
		const list = searchKeys.list(projectScope, config);
		expect(list.slice(0, 4)).toEqual(searchKeys.scope(projectScope));
		expect(list[4]).toBe("list");
		expect(
			searchKeys.counts(workspaceScope, config.filter, "status").slice(0, 3),
		).toEqual(searchKeys.scope(workspaceScope));
		// A different filter, group or today is a different query.
		const other = searchKeys.list(projectScope, config, {
			field: "status",
			key: "p1-s1",
		});
		expect(other).not.toEqual(list);
	});

	it("todayLocal is a calendar day", () => {
		expect(todayLocal()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});
});

describe("useTaskSearch and useTaskCounts", () => {
	it("page the tasks of a group 50 at a time and carry both totals", async () => {
		const tasks = Array.from({ length: 60 }, (_, i) =>
			makeTask({ number: i + 1, statusId: "p1-s1" }),
		);
		const db = installFakeApi({ tasks });
		const { result } = renderHook(
			() =>
				useTaskSearch(projectScope, config, { field: "status", key: "p1-s1" }),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.data).toBeDefined());
		expect(result.current.data?.pages[0]?.items).toHaveLength(50);
		expect(result.current.data?.pages[0]).toMatchObject({
			total: 60,
			scopeTotal: 60,
		});
		expect(result.current.hasNextPage).toBe(true);
		await result.current.fetchNextPage();
		await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
		expect(result.current.data?.pages[1]?.items).toHaveLength(10);
		expect(result.current.hasNextPage).toBe(false);
		const bodies = db.calls.map((c) => c.body);
		expect(bodies[0]).toMatchObject({
			projectId: "p1",
			within: { field: "status", key: "p1-s1" },
			limit: 50,
			today: todayLocal(),
		});
	});

	it("does not ask while disabled", () => {
		const db = installFakeApi();
		renderHook(
			() => useTaskSearch(projectScope, config, undefined, { enabled: false }),
			{
				wrapper,
			},
		);
		expect(db.calls).toEqual([]);
	});

	it("counts per status, zeros included, and the workspace scope has no projectId", async () => {
		const db = installFakeApi({
			tasks: [
				makeTask({ number: 1, statusId: "p1-s1" }),
				makeTask({ number: 2, statusId: "p1-s1" }),
				makeTask({ number: 3, statusId: "p1-s4" }),
			],
		});
		const { result } = renderHook(
			() => useTaskCounts(projectScope, config.filter, "status"),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.data).toBeDefined());
		expect(result.current.data).toEqual({
			total: 3,
			scopeTotal: 3,
			groups: [
				{ key: "p1-s1", count: 2 },
				{ key: "p1-s2", count: 0 },
				{ key: "p1-s3", count: 0 },
				{ key: "p1-s4", count: 1 },
				{ key: "p1-s5", count: 0 },
			],
		});
		const wide = renderHook(
			() => useTaskCounts(workspaceScope, config.filter, "priority"),
			{ wrapper },
		);
		await waitFor(() => expect(wide.result.current.data).toBeDefined());
		expect(db.calls.at(-1)?.body).not.toHaveProperty("projectId");
	});

	it("a filter the server rejects reaches the screen as an error", async () => {
		installFakeApi({
			failures: {
				"POST /workspaces/w1/tasks/search": {
					status: 422,
					code: "validation",
					message: "Valor no válido",
				},
			},
		});
		const { result } = renderHook(() => useTaskSearch(projectScope, config), {
			wrapper,
		});
		await waitFor(() => expect(result.current.isError).toBe(true));
	});
});

describe("counts placeholder", () => {
	it("keeps the old numbers for the same scope and grouping, never across them", async () => {
		const db = installFakeApi({ tasks: [makeTask({ number: 1 })] });
		const filtered: TaskFilter = {
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		};
		const { result, rerender } = renderHook(
			({ scope, filter, by }) => useTaskCounts(scope, filter, by),
			{
				wrapper,
				initialProps: {
					scope: projectScope,
					filter: config.filter,
					by: "status" as "status" | "assignee",
				},
			},
		);
		await waitFor(() => expect(result.current.data).toBeDefined());
		db.latency = 200;
		rerender({ scope: projectScope, filter: filtered, by: "status" });
		expect(result.current.isPlaceholderData).toBe(true);
		expect(result.current.data).toBeDefined();
		await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
		rerender({
			scope: projectScope,
			filter: filtered,
			by: "assignee" as const,
		});
		expect(result.current.data).toBeUndefined();
		await waitFor(() => expect(result.current.data).toBeDefined());
		rerender({
			scope: workspaceScope,
			filter: filtered,
			by: "assignee" as const,
		});
		expect(result.current.data).toBeUndefined();
	});

	it("keeps the old numbers when refiltering a workspace page", async () => {
		const db = installFakeApi({ tasks: [makeTask({ number: 1 })] });
		const filtered: TaskFilter = {
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		};
		const { result, rerender } = renderHook(
			({ filter }) => useTaskCounts(workspaceScope, filter, "assignee"),
			{ wrapper, initialProps: { filter: config.filter } },
		);
		await waitFor(() => expect(result.current.data).toBeDefined());
		db.latency = 200;
		rerender({ filter: filtered });
		expect(result.current.isPlaceholderData).toBe(true);
		expect(result.current.data).toBeDefined();
		await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
	});
});

/** Every mutation that changes tasks must leave cached searches and counts stale, at both scopes. */
describe("task changes refresh searches and counts", () => {
	const task = makeTask({ number: 1, statusId: "p1-s1" });

	/** Mounts a search and a count at each scope, then runs `act` and counts the requests that follow. */
	async function refreshed<T>(
		hook: () => T,
		act: (hooks: T) => Promise<unknown>,
		seed: Parameters<typeof installFakeApi>[0] = { tasks: [task] },
	) {
		const db = installFakeApi(seed);
		const { result } = renderHook(
			() => ({
				projectSearch: useTaskSearch(projectScope, config),
				workspaceSearch: useTaskSearch(workspaceScope, config),
				projectCounts: useTaskCounts(projectScope, config.filter, "status"),
				workspaceCounts: useTaskCounts(workspaceScope, config.filter, "status"),
				qc: useQueryClient(),
				hooks: hook(),
			}),
			{ wrapper },
		);
		await waitFor(() => {
			expect(result.current.projectSearch.data).toBeDefined();
			expect(result.current.workspaceSearch.data).toBeDefined();
			expect(result.current.projectCounts.data).toBeDefined();
			expect(result.current.workspaceCounts.data).toBeDefined();
		});
		const asked = () =>
			db.calls.filter(
				(c) =>
					c.path.endsWith("/tasks/search") || c.path.endsWith("/tasks/counts"),
			).length;
		const before = asked();
		await act(result.current.hooks);
		// Two searches and two counts, each asked again.
		await waitFor(() => expect(asked()).toBeGreaterThanOrEqual(before + 4));
	}

	it("creating a task", async () => {
		await refreshed(
			() => useCreateTask(),
			(m) => m.mutateAsync({ projectId: "p1", title: "Nueva" }),
		);
	});

	it("editing a task", async () => {
		await refreshed(
			() => useUpdateTask(detailOf(task)),
			(m) => m.mutateAsync({ priority: "high" }),
		);
	});

	it("moving a task leaves searches and counts to useBoardMove, which refreshes them once", async () => {
		const db = installFakeApi({ tasks: [task] });
		const { result } = renderHook(
			() => ({
				search: useTaskSearch(projectScope, config),
				counts: useTaskCounts(projectScope, config.filter, "status"),
				move: useMoveTask(),
			}),
			{ wrapper },
		);
		await waitFor(() => {
			expect(result.current.search.data).toBeDefined();
			expect(result.current.counts.data).toBeDefined();
		});
		const asked = () =>
			db.calls.filter(
				(c) =>
					c.path.endsWith("/tasks/search") || c.path.endsWith("/tasks/counts"),
			).length;
		const before = asked();
		await result.current.move.mutateAsync({
			id: "t1",
			statusId: "p1-s2",
			afterTaskId: null,
		});
		await new Promise((r) => setTimeout(r, 300));
		// The board's refresh after the optimistic picture is the only one (see board.test.tsx).
		expect(asked()).toBe(before);
	});

	it("deleting and restoring a task", async () => {
		await refreshed(
			() => useDeleteTask(),
			(m) => m.mutateAsync(detailOf(task)),
		);
		await refreshed(
			() => useRestoreTask(),
			(m) => m.mutateAsync("t1"),
			{ tasks: [], deletedTasks: [task] },
		);
	});

	it("renaming and deleting a status", async () => {
		await refreshed(
			() => useUpdateStatus("p1"),
			(m) => m.mutateAsync({ id: "p1-s2", category: "done" }),
		);
	});

	it("deleting a label", async () => {
		await refreshed(
			() => useDeleteLabel("w1"),
			(m) => m.mutateAsync("l1"),
			{ tasks: [{ ...task, labelIds: ["l1"] }], labels: [makeLabel()] },
		);
	});

	it("archiving a project", async () => {
		await refreshed(
			() => useSetProjectArchived("w1"),
			(m) => m.mutateAsync({ id: "p1", archived: true }),
		);
	});

	it("changing the project key", async () => {
		await refreshed(
			() => useUpdateProject("w1"),
			(m) => m.mutateAsync({ id: "p1", key: "WEB" }),
		);
	});

	it("changing who can see the project", async () => {
		await refreshed(
			() => useSetProjectAccess("w1", "p1"),
			(m) =>
				m.mutateAsync({ visibility: "workspace", teamIds: [], memberIds: [] }),
		);
	});

	it("invalidateTaskSearch with a project leaves other projects' searches alone", async () => {
		const db = installFakeApi({ tasks: [task] });
		const { result } = renderHook(
			() => ({
				search: useTaskSearch(projectScope, config),
				qc: useQueryClient(),
			}),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.search.data).toBeDefined());
		const before = db.calls.length;
		await invalidateTaskSearch(result.current.qc, "other-project");
		expect(db.calls.length).toBe(before);
		await invalidateTaskSearch(result.current.qc, "p1");
		expect(db.calls.length).toBe(before + 1);
	});
});
