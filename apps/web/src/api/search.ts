import type {
	CountTasksInput,
	GroupField,
	SearchTasksDTO,
	TaskCountsDTO,
	TaskFilter,
	ViewConfig,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useInfiniteQuery,
	useQuery,
} from "@tanstack/react-query";
import type { Scope } from "../features/views/TaskScope";
import { api } from "./client";
import { checked } from "./queries";
import { todayISO } from "./today";

/** Tasks per request of a search: a group shows this many and "Cargar más" asks for the next. */
export const SEARCH_PAGE_SIZE = 50;

/** Today as a `YYYY-MM-DD` calendar day on the clock of the person (the server never guesses it). */
export const todayLocal = (): string => todayISO();

/** A field a count or a search can split by: a list's group, or `owner` (a person's swimlane). */
export type QueryGroupField = Exclude<GroupField, "none"> | "owner";

/** "Only this group" of a grouped view; a null key is the group without a value. */
export type Within = {
	field: QueryGroupField;
	key: string | null;
};

/** One group, or a cell of a board with lanes: the lane, then the column. */
export type WithinPath = Within | readonly [Within, Within];

type KeyScope = Pick<Scope, "workspace" | "project">;

/**
 * Search and counts of one scope share a prefix: a project's is under that project, the whole
 * workspace's under the workspace. `scope(...)` is what every task mutation invalidates.
 */
export const searchKeys = {
	scope: ({ workspace, project }: KeyScope) =>
		project
			? (["projects", project.id, "tasks", "search"] as const)
			: (["workspaces", workspace.id, "tasks-search"] as const),
	list: (
		scope: KeyScope,
		config: Pick<ViewConfig, "filter" | "sort">,
		within?: WithinPath,
	) =>
		[
			...searchKeys.scope(scope),
			"list",
			{
				filter: config.filter,
				sort: config.sort,
				// The whole path: a cell of a lane is not the column of the board without lanes.
				within: within ?? null,
				today: todayLocal(),
			},
		] as const,
	/** With `thenBy`, every group is split again (a lane's tasks per column). */
	counts: (
		scope: KeyScope,
		filter: TaskFilter,
		groupBy: QueryGroupField,
		thenBy?: QueryGroupField,
	) =>
		[
			...searchKeys.scope(scope),
			"counts",
			{
				filter,
				groupBy,
				...(thenBy ? { thenBy } : {}),
				today: todayLocal(),
			},
		] as const,
};

/**
 * Counts of the same scope and grouping: a different filter may reuse the old numbers meanwhile.
 * The key is `[...scope, "counts", { filter, groupBy, today }]` for a project and for the whole
 * workspace alike, so the options are always the last part and the rest is compared as it is.
 */
function sameCountsShape(
	key: readonly unknown[],
	scope: KeyScope,
	groupBy: QueryGroupField,
	thenBy: QueryGroupField | undefined,
) {
	const mine = searchKeys.counts(scope, { conditions: [] }, groupBy);
	const last = mine.length - 1;
	const options = key[last] as
		| { groupBy?: unknown; thenBy?: unknown }
		| undefined;
	return (
		key.length === mine.length &&
		mine.slice(0, last).every((part, i) => part === key[i]) &&
		options?.groupBy === groupBy &&
		options?.thenBy === thenBy
	);
}

/** Every search and every count is stale: a task changed (or was created, moved, removed). */
export function invalidateTaskSearch(qc: QueryClient, projectId?: string) {
	const jobs = [
		qc.invalidateQueries({
			queryKey: ["workspaces"],
			predicate: (q) => q.queryKey[2] === "tasks-search",
		}),
		qc.invalidateQueries({
			queryKey: ["projects"],
			predicate: (q) =>
				q.queryKey[2] === "tasks" &&
				q.queryKey[3] === "search" &&
				(projectId === undefined || q.queryKey[1] === projectId),
		}),
		// The epics of a project are one more search: any task event of the project can change them.
		qc.invalidateQueries({
			queryKey: ["projects"],
			predicate: (q) =>
				q.queryKey[2] === "epics" &&
				(projectId === undefined || q.queryKey[1] === projectId),
		}),
	];
	return Promise.all(jobs);
}

const wsPath = (scope: KeyScope) =>
	`/workspaces/${encodeURIComponent(scope.workspace.id)}`;

/**
 * The tasks of a scope that match a view, 50 at a time, in the view's order. `within` narrows it to
 * one group. Every page carries `total` (matching) and `scopeTotal` (everything in scope).
 */
export function useTaskSearch(
	scope: KeyScope,
	config: Pick<ViewConfig, "filter" | "sort">,
	within?: WithinPath,
	opts: { enabled?: boolean } = {},
) {
	return useInfiniteQuery({
		queryKey: searchKeys.list(scope, config, within),
		enabled: opts.enabled !== false,
		initialPageParam: null as string | null,
		queryFn: async ({ pageParam, signal }) =>
			checked(
				await api<SearchTasksDTO>(
					"POST",
					`${wsPath(scope)}/tasks/search`,
					{
						...(scope.project ? { projectId: scope.project.id } : {}),
						filter: config.filter,
						sort: config.sort,
						...(within ? { within } : {}),
						today: todayLocal(),
						limit: SEARCH_PAGE_SIZE,
						...(pageParam !== null ? { cursor: pageParam } : {}),
					},
					{ signal },
				),
				(s) => s.SearchTasksDTO,
			),
		getNextPageParam: (last) => last.nextCursor ?? undefined,
	});
}

/**
 * How many tasks match the filter in each group (`status` of a project lists every status, zeros
 * included). With `thenBy` each group carries `sub`, its tasks split by that second field.
 */
export function useTaskCounts(
	scope: KeyScope,
	filter: TaskFilter,
	groupBy: QueryGroupField,
	opts: { enabled?: boolean; thenBy?: QueryGroupField } = {},
) {
	const { thenBy } = opts;
	return useQuery<TaskCountsDTO>({
		queryKey: searchKeys.counts(scope, filter, groupBy, thenBy),
		// The numbers stay on screen until the new ones arrive: no blank between two filters. Only
		// within the same scope and grouping: the old groups are not the new ones.
		placeholderData: (previous, previousQuery) =>
			previousQuery &&
			sameCountsShape(previousQuery.queryKey, scope, groupBy, thenBy)
				? previous
				: undefined,
		enabled: opts.enabled !== false,
		queryFn: async ({ signal }) => {
			const body: Omit<CountTasksInput, "workspaceId"> = {
				...(scope.project ? { projectId: scope.project.id } : {}),
				filter,
				today: todayLocal(),
				groupBy,
				...(thenBy ? { thenBy } : {}),
			};
			return checked(
				await api<TaskCountsDTO>(
					"POST",
					`${wsPath(scope)}/tasks/counts`,
					body,
					{ signal },
				),
				(s) => s.TaskCountsDTO,
			);
		},
	});
}

/** Tasks per request of the timeline and the calendar: the most the server gives at once. */
const ALL_PAGE_SIZE = 200;

/** Only the tasks due between these two days, both included (`YYYY-MM-DD`). */
export interface DueWindow {
	dueAfter: string;
	dueBefore: string;
}

/**
 * Every task of a project that matches `filter`, in the project's order, up to `max` (the timeline
 * and the calendar draw them all at once); with `window`, only those due in it. Under the scope's
 * search key, so every task event of the project refreshes it; each window is its own query.
 * `truncated` says there were more.
 */
export function useAllTasks(
	scope: KeyScope,
	filter: TaskFilter,
	max: number,
	window?: DueWindow,
) {
	return useQuery({
		queryKey: [
			...searchKeys.scope(scope),
			"all",
			{ filter, max, window: window ?? null, today: todayLocal() },
		] as const,
		queryFn: async ({ signal }) => {
			const items: SearchTasksDTO["items"] = [];
			let cursor: string | undefined;
			let truncated = false;
			do {
				const page = await checked(
					await api<SearchTasksDTO>(
						"POST",
						`${wsPath(scope)}/tasks/search`,
						{
							...(scope.project ? { projectId: scope.project.id } : {}),
							filter,
							sort: { field: "rank", dir: "asc" },
							today: todayLocal(),
							...(window
								? { dueAfter: window.dueAfter, dueBefore: window.dueBefore }
								: {}),
							limit: ALL_PAGE_SIZE,
							...(cursor !== undefined ? { cursor } : {}),
						},
						{ signal },
					),
					(s) => s.SearchTasksDTO,
				);
				items.push(...page.items);
				cursor = page.nextCursor ?? undefined;
				if (items.length >= max) {
					truncated = cursor !== undefined || items.length > max;
					break;
				}
			} while (cursor !== undefined);
			return { items: items.slice(0, max), truncated };
		},
	});
}

/**
 * How many tasks of the scope match `filter`: the `total` of a search of one task (the calendar's
 * "N sin fecha límite"). Under the scope's search key, so every task event refreshes it.
 */
export function useSearchTotal(
	scope: KeyScope,
	filter: TaskFilter,
	opts: { enabled?: boolean } = {},
) {
	return useQuery({
		queryKey: [
			...searchKeys.scope(scope),
			"total",
			{ filter, today: todayLocal() },
		] as const,
		enabled: opts.enabled !== false,
		queryFn: async ({ signal }) =>
			(
				await checked(
					await api<SearchTasksDTO>(
						"POST",
						`${wsPath(scope)}/tasks/search`,
						{
							...(scope.project ? { projectId: scope.project.id } : {}),
							filter,
							sort: { field: "rank", dir: "asc" },
							today: todayLocal(),
							limit: 1,
						},
						{ signal },
					),
					(s) => s.SearchTasksDTO,
				)
			).total,
	});
}

/** The most epics a project's list asks for (the server's page limit): more are not named on rows. */
export const EPICS_LIMIT = 200;

/** One epic as the rows, the filter and the epic field name it. */
export interface EpicInfo {
	id: string;
	ref: string;
	title: string;
	statusId: string;
}

/** Cached per project, and marked stale by every task event of that project (`invalidateTaskSearch`). */
export const epicKeys = {
	project: (projectId: string) => ["projects", projectId, "epics"] as const,
};

/** The request behind the epics of one project (shared by a project's pages and the workspace's). */
export function projectEpicsQuery(workspaceId: string, projectId: string) {
	return {
		queryKey: epicKeys.project(projectId),
		queryFn: async ({
			signal,
		}: {
			signal: AbortSignal;
		}): Promise<EpicInfo[]> => {
			const result = await checked(
				await api<SearchTasksDTO>(
					"POST",
					`/workspaces/${encodeURIComponent(workspaceId)}/tasks/search`,
					{
						projectId,
						filter: {
							conditions: [{ field: "type", op: "is", values: ["epic"] }],
						},
						sort: { field: "rank", dir: "asc" },
						today: todayLocal(),
						limit: EPICS_LIMIT,
					},
					{ signal },
				),
				(s) => s.SearchTasksDTO,
			);
			return result.items.map(({ id, ref, title, statusId }) => ({
				id,
				ref,
				title,
				statusId,
			}));
		},
	};
}

/**
 * The epics of one project (`type is epic`, up to 200): the names rows and cards show, what the epic
 * field offers and the values of the "Épica" filter. Asks only when `enabled`.
 */
export function useProjectEpics(
	workspaceId: string | undefined,
	projectId: string,
	enabled = true,
) {
	return useQuery({
		...projectEpicsQuery(workspaceId ?? "", projectId),
		enabled: enabled && workspaceId !== undefined,
	});
}
