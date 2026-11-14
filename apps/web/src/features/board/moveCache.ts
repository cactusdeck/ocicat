import type {
	SearchTasksDTO,
	StatusDTO,
	TaskCountsDTO,
	TaskFilter,
	TaskSort,
	TaskSummaryDTO,
	ViewConfig,
} from "@cactusdeck/pulso-shared";
import {
	type InfiniteData,
	type QueryClient,
	type QueryKey,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { invalidateTaskSearch, searchKeys } from "../../api/search";
import { useMoveTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { useToast } from "../../ui";
import { useShell } from "../shell/ShellContext";
import type { Scope } from "../views/TaskScope";

type KeyScope = Pick<Scope, "workspace" | "project">;
type Config = Pick<ViewConfig, "filter" | "sort">;
type Pages = InfiniteData<SearchTasksDTO, string | null>;

/** One task going to a status: after a card, to the top (`afterTaskId: null`) or to the bottom. */
export interface BoardMove {
	task: TaskSummaryDTO;
	to: Pick<StatusDTO, "id" | "category">;
	/** null = top of the column. Ignored with `atEnd`. */
	afterTaskId?: string | null;
	atEnd?: boolean;
	/** What the moved card shows as finished (kept as it was when left out). */
	completedAt?: number | null;
}

/** What `applyMove` changed, enough for `rollbackMove` to put every cache back. */
export interface Snapshot {
	/** The caches it touched with what they held before. */
	entries: [QueryKey, unknown][];
	/** The filter leaves the destination out: the card is gone from the board. */
	hidden: boolean;
}

/** Only the manual order (rank, ascending) can say where a card goes. */
export const isManualOrder = (sort: TaskSort): boolean =>
	sort.field === "rank" && sort.dir === "asc";

/** True when a status or category condition of the filter leaves out `status`. */
export function hidesStatus(
	filter: TaskFilter,
	status: Pick<StatusDTO, "id" | "category">,
): boolean {
	return filter.conditions.some((c) => {
		if (c.field !== "status" && c.field !== "statusCategory") return false;
		const value = c.field === "status" ? status.id : status.category;
		return c.values.includes(value) !== (c.op === "is");
	});
}

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

interface Cached<T> {
	key: QueryKey;
	data: T;
	status: string | null;
}

/** The status-column lists of the scope that were asked with exactly this filter and sort. */
function columnLists(qc: QueryClient, scope: KeyScope, config: Config) {
	const base = searchKeys.scope(scope);
	const found: Cached<Pages>[] = [];
	for (const [key, data] of qc.getQueriesData<Pages>({
		queryKey: [...base, "list"],
	})) {
		const opts = key[base.length + 1] as
			| {
					filter: TaskFilter;
					sort: TaskSort;
					within: { field: string; key: string | null } | null;
			  }
			| undefined;
		if (
			!data ||
			opts?.within?.field !== "status" ||
			!same(opts.filter, config.filter) ||
			!same(opts.sort, config.sort)
		)
			continue;
		found.push({ key, data, status: opts.within.key });
	}
	return found;
}

/** The counts per status asked with this filter. */
function statusCounts(qc: QueryClient, scope: KeyScope, config: Config) {
	const base = searchKeys.scope(scope);
	const found: Cached<TaskCountsDTO>[] = [];
	for (const [key, data] of qc.getQueriesData<TaskCountsDTO>({
		queryKey: [...base, "counts"],
	})) {
		const opts = key[base.length + 1] as
			| { filter: TaskFilter; groupBy: string }
			| undefined;
		if (
			!data ||
			opts?.groupBy !== "status" ||
			!same(opts.filter, config.filter)
		)
			continue;
		found.push({ key, data, status: null });
	}
	return found;
}

const without = (data: Pages, taskId: string): Pages => ({
	...data,
	pages: data.pages.map((page) =>
		page.items.some((i) => i.id === taskId)
			? { ...page, items: page.items.filter((i) => i.id !== taskId) }
			: page,
	),
});

const withTotal = (data: Pages, delta: number): Pages =>
	delta === 0
		? data
		: {
				...data,
				pages: data.pages.map((p) => ({ ...p, total: p.total + delta })),
			};

/** Puts `task` where the move says, or returns null when that place is not in the loaded pages. */
function inserted(
	data: Pages,
	task: TaskSummaryDTO,
	move: BoardMove,
): Pages | null {
	const { pages } = data;
	const last = pages.length - 1;
	if (last < 0) return null;
	const put = (page: number, at: number): Pages => ({
		...data,
		pages: pages.map((p, i) =>
			i === page
				? { ...p, items: [...p.items.slice(0, at), task, ...p.items.slice(at)] }
				: p,
		),
	});
	if (move.atEnd) {
		const tail = pages[last];
		return tail && tail.nextCursor === null
			? put(last, tail.items.length)
			: null;
	}
	if (move.afterTaskId == null) return put(0, 0);
	for (const [i, page] of pages.entries()) {
		const at = page.items.findIndex((x) => x.id === move.afterTaskId);
		if (at !== -1) return put(i, at + 1);
	}
	return null;
}

/**
 * Makes the screen show the move before the server answers. In every status column of the scope
 * (asked with this view's filter and sort) the card leaves its column and, in manual order, enters
 * the target at its place when that place is loaded; a column without pages, a neighbour that is
 * not loaded or another order change only the counts (the settled move refreshes the column). The
 * counts per status follow. Nothing is touched for any other filter, sort or scope.
 */
export function applyMove(
	qc: QueryClient,
	scope: KeyScope,
	config: Config,
	move: BoardMove,
): Snapshot {
	const { task, to } = move;
	const entries: [QueryKey, unknown][] = [];
	const set = <T>(key: QueryKey, before: T, after: T) => {
		if (after === before) return;
		entries.push([key, before]);
		qc.setQueryData(key, after);
	};
	const moved: TaskSummaryDTO = {
		...task,
		statusId: to.id,
		completedAt:
			move.completedAt !== undefined ? move.completedAt : task.completedAt,
	};
	const sameColumn = to.id === task.statusId;
	const manual = isManualOrder(config.sort);
	const hidden = !sameColumn && hidesStatus(config.filter, to);

	for (const { key, data, status } of columnLists(qc, scope, config)) {
		if (sameColumn) {
			if (status !== to.id || !manual) continue;
			const next = inserted(without(data, task.id), moved, move);
			if (next) set(key, data, next);
		} else if (status === task.statusId) {
			set(key, data, withTotal(without(data, task.id), -1));
		} else if (status === to.id && !hidden) {
			const placed = manual ? inserted(data, moved, move) : null;
			set(key, data, withTotal(placed ?? data, 1));
		}
	}

	if (!sameColumn) {
		for (const { key, data } of statusCounts(qc, scope, config)) {
			set(key, data, {
				...data,
				total: hidden ? Math.max(0, data.total - 1) : data.total,
				groups: data.groups.map((g) =>
					g.key === task.statusId
						? { ...g, count: Math.max(0, g.count - 1) }
						: g.key === to.id && !hidden
							? { ...g, count: g.count + 1 }
							: g,
				),
			});
		}
	}
	return { entries, hidden };
}

/** Puts every cache `applyMove` touched back exactly as it was. */
export function rollbackMove(qc: QueryClient, snapshot: Snapshot): void {
	for (const [key, data] of snapshot.entries) qc.setQueryData(key, data);
}

/**
 * The card (or row) that moved is a new element once the screen shows it in its place, and the menu
 * that held the focus went with the old one: the focus goes to the new "Mover" button as soon as it
 * exists (a few frames), or stays with the old one if the card did not change place.
 */
function refocusMoved(taskId: string) {
	const find = () =>
		document.querySelector<HTMLElement>(
			`[data-task-id="${taskId}"] [data-move-trigger]`,
		);
	const before = find();
	let frames = 0;
	const look = () => {
		const now = find();
		if (now && now !== before) now.focus();
		else if (++frames < 30) requestAnimationFrame(look);
		else before?.focus();
	};
	requestAnimationFrame(look);
}

/** What a screen with draggable or movable tasks needs from a move. */
export interface BoardMover {
	/**
	 * Moves `task` to `toStatusId`: after `afterTaskId` (null = top of the column), or to the bottom
	 * with `{ atEnd: true }`. The screen changes now; the request goes after; any failure puts it back.
	 */
	move(
		task: TaskSummaryDTO,
		toStatusId: string,
		afterTaskId: string | null,
		options?: { atEnd?: boolean },
	): void;
	/** Tasks whose move has not been answered yet. */
	pendingIds: ReadonlySet<string>;
	/** Whoever can write in an open project (not a guest, not archived, one project). */
	canMove: boolean;
}

/**
 * Optimistic moves of tasks between the status columns of a view (the board, or the list grouped by
 * status). Without the manual order a move only changes the status: the server is asked to put the
 * task on top, which nobody sees, and the card takes its place from the view's own order.
 */
export function useBoardMove(scope: Scope, config: Config): BoardMover {
	const qc = useQueryClient();
	const t = useT();
	const toast = useToast();
	const { isGuest } = useShell();
	const mutation = useMoveTask();
	const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
	const inFlight = useRef(new Set<string>());
	const { filter, sort } = config;
	const project = scope.project;
	const canMove = !!project && !isGuest && project.archivedAt === null;

	const move = useCallback<BoardMover["move"]>(
		(task, toStatusId, afterTaskId, options) => {
			const to = scope.statuses.find((s) => s.id === toStatusId);
			if (!canMove || !to || inFlight.current.has(task.id)) return;
			inFlight.current.add(task.id);
			setPendingIds(new Set(inFlight.current));
			const view = { filter, sort };
			const manual = isManualOrder(sort);
			const atEnd = manual && options?.atEnd === true;
			const after = manual ? afterTaskId : null;
			const finished = to.category === "done" || to.category === "canceled";
			refocusMoved(task.id);
			void (async () => {
				// A refetch under way would bring back the old picture over this one.
				await qc.cancelQueries({ queryKey: searchKeys.scope(scope) });
				const snapshot = applyMove(qc, scope, view, {
					task,
					to,
					...(atEnd ? { atEnd } : { afterTaskId: after }),
					completedAt: finished ? (task.completedAt ?? Date.now()) : null,
				});
				if (snapshot.hidden)
					toast.show({
						title: t("board.movedHidden", { ref: task.ref, status: to.name }),
						tone: "info",
					});
				try {
					await mutation.mutateAsync({
						id: task.id,
						statusId: to.id,
						...(atEnd ? { atEnd } : { afterTaskId: after }),
					});
				} catch {
					// Any failure (a refusal, a task that is gone, no network) shows the old picture.
					rollbackMove(qc, snapshot);
					toast.show({
						title: t("board.moveFailed", { ref: task.ref }),
						tone: "error",
					});
				} finally {
					inFlight.current.delete(task.id);
					setPendingIds(new Set(inFlight.current));
					void invalidateTaskSearch(qc, project?.id);
				}
			})();
		},
		[canMove, filter, sort, scope, project, qc, t, toast, mutation],
	);
	return { move, pendingIds, canMove };
}
