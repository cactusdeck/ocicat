import type {
	MoveTaskInput,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
	invalidateTaskSearch,
	searchKeys,
	type WithinPath,
} from "../../api/search";
import { useMoveTask, usePatchTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { holdProject } from "../../realtime/invalidate";
import { useToast } from "../../ui";
import { announce } from "../common/announce";
import { useWipToast } from "../common/useWipToast";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import type { Scope } from "../views/TaskScope";
import {
	hidesLane,
	inLane,
	type LaneField,
	laneFieldOf,
	laneKeyOf,
	laneName,
	lanePatch,
	laneRefusal,
	PROJECT_LANES,
	WORKSPACE_LANES,
} from "./lanes";

type KeyScope = Pick<Scope, "workspace" | "project">;
/**
 * What the columns of a board are: a project's statuses, or (the workspace's board) the categories
 * of status, each holding the statuses of that category of every project.
 */
export type ColumnField = "status" | "statusCategory";
/**
 * The view a move is drawn in: its filter, its order, on a board with lanes their field, and what
 * its columns are (statuses when left out).
 */
type Config = Pick<ViewConfig, "filter" | "sort"> & {
	lanes?: LaneField;
	columns?: ColumnField;
};
type Pages = InfiniteData<SearchTasksDTO, string | null>;

/** One task going to a column: after a card, to the top (`afterTaskId: null`) or to the bottom. */
export interface BoardMove {
	task: TaskSummaryDTO;
	/** The column: a status, or on the workspace's board a category (its id is the category). */
	to: Pick<StatusDTO, "id" | "category">;
	/** The column the task is in now (its status when left out). */
	from?: string;
	/** The status the moved card shows (the column's own id when left out). */
	statusId?: string;
	/** null = top of the column. Ignored with `atEnd`. */
	afterTaskId?: string | null;
	atEnd?: boolean;
	/** What the moved card shows as finished (kept as it was when left out). */
	completedAt?: number | null;
	/** On a board with lanes, the lane it goes to (left out: it stays in its lane). */
	toLane?: string | null;
	/** It keeps its place in the manual order: it lands where its rank says (the lane menu). */
	byRank?: boolean;
	/** Who is looking: the "me" of a person filter. */
	me?: string;
}

/** Puts one cache back the way this move found it, over whatever it holds now (undefined: drop it). */
type Undo = (current: never) => unknown;

/** What `applyMove` changed, enough for `rollbackMove` to undo that move alone. */
export interface Snapshot {
	/** The caches it touched, each with the undo of what this move did to it. */
	entries: [QueryKey, Undo][];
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

/**
 * Where a card is: a column of a board without lanes (`lane` left out), or one cell, the column of
 * a lane (`lane` null for the lane without a value). `status` is the column's key.
 */
interface Cell {
	status: string;
	lane?: string | null;
}
const isCell = (a: Cell, b: Cell) => a.status === b.status && a.lane === b.lane;

interface Cached<T> {
	key: QueryKey;
	data: T;
}

type Level = { field: string; key: string | null };

/** The cell a list was asked for, if it is one of this view's (lane and column, or column alone). */
function cellOf(
	within: Level | Level[] | null,
	lanes: LaneField | undefined,
	columns: ColumnField,
) {
	if (lanes === undefined)
		return within && !Array.isArray(within) && within.field === columns
			? ({ status: within.key ?? "" } satisfies Cell)
			: null;
	if (!Array.isArray(within) || within.length !== 2) return null;
	const [lane, column] = within;
	return lane?.field === lanes && column?.field === columns
		? ({ lane: lane.key, status: column.key ?? "" } satisfies Cell)
		: null;
}

/** The search of one cell (or column) of this view. */
const withinOf = (
	cell: Cell,
	lanes: LaneField | undefined,
	columns: ColumnField,
): WithinPath =>
	lanes === undefined
		? { field: columns, key: cell.status }
		: [
				{ field: lanes, key: cell.lane ?? null },
				{ field: columns, key: cell.status },
			];

/**
 * The lists of the scope's columns (or, with lanes, its cells) that were asked with exactly this
 * filter and sort. A board with lanes and one without never share a list.
 */
function columnLists(qc: QueryClient, scope: KeyScope, config: Config) {
	const base = searchKeys.scope(scope);
	const found: (Cached<Pages> & { cell: Cell })[] = [];
	for (const [key, data] of qc.getQueriesData<Pages>({
		queryKey: [...base, "list"],
	})) {
		const opts = key[base.length + 1] as
			| {
					filter: TaskFilter;
					sort: TaskSort;
					within: Level | Level[] | null;
			  }
			| undefined;
		const cell = opts
			? cellOf(opts.within, config.lanes, config.columns ?? "status")
			: null;
		if (
			!data ||
			!opts ||
			!cell ||
			!same(opts.filter, config.filter) ||
			!same(opts.sort, config.sort)
		)
			continue;
		found.push({ key, data, cell });
	}
	return found;
}

/**
 * The counts asked with this filter, grouped by `groupBy` and, when given, split again by `thenBy`:
 * per column, or per lane and then column (the cells).
 */
function countsBy(
	qc: QueryClient,
	scope: KeyScope,
	config: Config,
	groupBy: string,
	thenBy?: string,
) {
	const base = searchKeys.scope(scope);
	const found: Cached<TaskCountsDTO>[] = [];
	for (const [key, data] of qc.getQueriesData<TaskCountsDTO>({
		queryKey: [...base, "counts"],
	})) {
		const opts = key[base.length + 1] as
			| { filter: TaskFilter; groupBy: string; thenBy?: string }
			| undefined;
		if (
			!data ||
			opts?.groupBy !== groupBy ||
			opts.thenBy !== thenBy ||
			!same(opts.filter, config.filter)
		)
			continue;
		found.push({ key, data });
	}
	return found;
}
const statusCounts = (qc: QueryClient, scope: KeyScope, config: Config) =>
	countsBy(qc, scope, config, config.columns ?? "status");
const laneCounts = (qc: QueryClient, scope: KeyScope, config: Config) =>
	config.lanes
		? countsBy(qc, scope, config, config.lanes, config.columns ?? "status")
		: [];

/** One lane's group of the two-level counts with `delta` tasks more in the column `key`. */
function shifted(
	group: TaskCountsDTO["groups"][number],
	key: string,
	delta: number,
): TaskCountsDTO["groups"][number] {
	const sub = group.sub ?? [];
	return {
		...group,
		count: Math.max(0, group.count + delta),
		sub: sub.some((s) => s.key === key)
			? sub.map((s) =>
					s.key === key ? { ...s, count: Math.max(0, s.count + delta) } : s,
				)
			: [...sub, { key, count: Math.max(0, delta) }],
	};
}

const itemsOf = (data: Pages) => data.pages.flatMap((page) => page.items);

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

/** Where `taskId` sits in the loaded pages: the card before it (null: first) and its place. */
function placeOf(data: Pages, taskId: string) {
	const list = itemsOf(data);
	const index = list.findIndex((x) => x.id === taskId);
	if (index === -1) return null;
	return { prevId: index > 0 ? (list[index - 1]?.id ?? null) : null, index };
}

/**
 * `task` back after the card `prevId` (null: first), wherever that card is now; when it is gone,
 * at `index` of the loaded cards. Nothing else changes, totals included.
 */
function putBack(
	data: Pages,
	task: TaskSummaryDTO,
	place: { prevId: string | null; index: number },
): Pages {
	const rest = without(data, task.id);
	const list = itemsOf(rest);
	const at =
		place.prevId === null
			? 0
			: list.findIndex((x) => x.id === place.prevId) + 1 ||
				Math.min(place.index, list.length);
	let seen = 0;
	const last = rest.pages.length - 1;
	return {
		...rest,
		pages: rest.pages.map((page, i) => {
			const from = seen;
			seen += page.items.length;
			if ((at >= from && at < seen) || (i === last && at >= seen))
				return {
					...page,
					items: [
						...page.items.slice(0, at - from),
						task,
						...page.items.slice(at - from),
					],
				};
			return page;
		}),
	};
}

/**
 * The undo of a change to the counts: every group (and pair of a lane and column) gets back what
 * the move added or took, over the numbers it holds now; a group or pair the move created goes away
 * again once it is empty.
 */
function countsUndo(before: TaskCountsDTO, after: TaskCountsDTO) {
	type Group = TaskCountsDTO["groups"][number];
	type Sub = NonNullable<Group["sub"]>[number];
	const diff = <T extends { key: string | null; count: number }>(
		old: readonly T[],
		next: readonly T[],
	) => {
		const was = new Map(old.map((x) => [x.key, x]));
		return new Map(
			next.map((x) => {
				const o = was.get(x.key);
				return [x.key, { delta: x.count - (o?.count ?? 0), added: !o }];
			}),
		);
	};
	const groups = diff(before.groups, after.groups);
	const subs = new Map(
		after.groups.map((g) => [
			g.key,
			diff(before.groups.find((o) => o.key === g.key)?.sub ?? [], g.sub ?? []),
		]),
	);
	const totalDelta = after.total - before.total;
	return (current: TaskCountsDTO): TaskCountsDTO => ({
		...current,
		total: current.total - totalDelta,
		groups: current.groups.flatMap((g): Group[] => {
			const d = groups.get(g.key);
			if (!d) return [g];
			const count = g.count - d.delta;
			if (d.added && count <= 0) return [];
			const subDiff = subs.get(g.key);
			const sub = g.sub?.flatMap((s): Sub[] => {
				const sd = subDiff?.get(s.key);
				if (!sd) return [s];
				const n = s.count - sd.delta;
				if (sd.added && n <= 0) return [];
				return [n === s.count ? s : { ...s, count: n }];
			});
			if (count === g.count && sub === undefined) return [g];
			return [{ ...g, count, ...(sub !== undefined ? { sub } : {}) } as Group];
		}),
	});
}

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
	if (move.byRank) {
		// The manual order is the rank: before the first loaded card that comes after it.
		for (const [i, page] of pages.entries()) {
			const at = page.items.findIndex((x) => x.rank > task.rank);
			if (at !== -1) return put(i, at);
		}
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
 * Makes the screen show the move before the server answers. In every column of the scope (asked
 * with this view's filter and sort) the card leaves its column and, in manual order, enters the
 * target at its place when that place is loaded; a column without pages, a neighbour that is not
 * loaded or another order change only the counts (the settled move refreshes the column). The
 * counts per column follow. Nothing is touched for any other filter, sort or scope.
 *
 * On a board with lanes the same happens to the cells (a lane's column): the card can change lane
 * and column at once, it reads as it will in its new lane (its person or epic), and the counts of
 * both levels (per lane and per lane and column) follow too.
 *
 * Every cache it changes is recorded with the undo of this move alone: `rollbackMove` puts the card
 * back without undoing what other moves on their way did to the same caches.
 */
export function applyMove(
	qc: QueryClient,
	scope: KeyScope,
	config: Config,
	move: BoardMove,
): Snapshot {
	const { task, to } = move;
	const entries: [QueryKey, Undo][] = [];
	const set = <T>(
		key: QueryKey,
		before: T,
		after: T,
		undo: (current: T) => unknown,
	) => {
		if (after === before) return;
		entries.push([key, undo as Undo]);
		qc.setQueryData(key, after);
	};
	const columns = config.columns ?? "status";
	const lanes = config.lanes;
	const fromKey = move.from ?? task.statusId;
	const fromLane = lanes ? laneKeyOf(task, lanes) : undefined;
	const toLane = lanes && move.toLane !== undefined ? move.toLane : fromLane;
	const laneChanges = lanes !== undefined && toLane !== fromLane;
	const statusId = move.statusId ?? to.id;
	let moved: TaskSummaryDTO = {
		...task,
		statusId,
		completedAt:
			move.completedAt !== undefined ? move.completedAt : task.completedAt,
	};
	if (lanes && laneChanges) moved = inLane(moved, lanes, toLane ?? null);
	const from: Cell = lanes
		? { status: fromKey, lane: fromLane }
		: { status: fromKey };
	const target: Cell = lanes
		? { status: to.id, lane: toLane }
		: { status: to.id };
	const sameColumn = to.id === fromKey;
	const sameCell = sameColumn && !laneChanges;
	const manual = isManualOrder(config.sort);
	const hidden =
		(!sameColumn &&
			hidesStatus(config.filter, { id: statusId, category: to.category })) ||
		(laneChanges && hidesLane(config.filter, moved, move.me));
	const leaves = (cur: Pages) => withTotal(without(cur, task.id), -1);

	for (const { key, data, cell } of columnLists(qc, scope, config)) {
		const place = placeOf(data, task.id);
		if (sameCell) {
			if (!isCell(cell, target) || !manual || !place) continue;
			const next = inserted(without(data, task.id), moved, move);
			if (next) set(key, data, next, (cur: Pages) => putBack(cur, task, place));
		} else if (isCell(cell, from)) {
			set(key, data, withTotal(without(data, task.id), -1), (cur: Pages) =>
				withTotal(
					place && !placeOf(cur, task.id) ? putBack(cur, task, place) : cur,
					1,
				),
			);
		} else if (isCell(cell, target) && !hidden) {
			const placed = manual ? inserted(data, moved, move) : null;
			set(key, data, withTotal(placed ?? data, 1), leaves);
		}
	}

	if (!sameCell && !hidden) {
		// A column (or cell) the counts say is empty is never asked for: the card still lands in it now.
		const lists = columnLists(qc, scope, config);
		const known = lanes
			? laneCounts(qc, scope, config).find(({ data }) => {
					const lane = data.groups.find((g) => g.key === toLane);
					return (
						lane !== undefined &&
						(lane.sub?.find((s) => s.key === to.id)?.count ?? 0) === 0
					);
				})
			: statusCounts(qc, scope, config).find(
					({ data }) => data.groups.find((g) => g.key === to.id)?.count === 0,
				);
		if (known && !lists.some((l) => isCell(l.cell, target))) {
			set(
				searchKeys.list(scope, config, withinOf(target, lanes, columns)),
				undefined as Pages | undefined,
				{
					pages: [
						{
							items: [moved],
							total: 1,
							scopeTotal: known.data.scopeTotal,
							nextCursor: null,
						},
					],
					pageParams: [null],
				},
				// The cell it made goes away again if nothing else came into it meanwhile.
				(cur: Pages | undefined) => {
					if (!cur) return undefined;
					const rest = without(cur, task.id);
					return itemsOf(rest).length === 0 ? undefined : withTotal(rest, -1);
				},
			);
		}
	}

	const recount = (key: QueryKey, data: TaskCountsDTO, next: TaskCountsDTO) =>
		set(key, data, next, countsUndo(data, next));
	if (!sameColumn) {
		for (const { key, data } of statusCounts(qc, scope, config)) {
			recount(key, data, {
				...data,
				total: hidden ? Math.max(0, data.total - 1) : data.total,
				groups: data.groups.map((g) =>
					g.key === fromKey
						? { ...g, count: Math.max(0, g.count - 1) }
						: g.key === to.id && !hidden
							? { ...g, count: g.count + 1 }
							: g,
				),
			});
		}
	} else if (hidden) {
		// Same column, but the new lane is filtered out: the column holds one task less.
		for (const { key, data } of statusCounts(qc, scope, config)) {
			recount(key, data, {
				...data,
				total: Math.max(0, data.total - 1),
				groups: data.groups.map((g) =>
					g.key === fromKey ? { ...g, count: Math.max(0, g.count - 1) } : g,
				),
			});
		}
	}

	if (lanes && !sameCell) {
		for (const { key, data } of laneCounts(qc, scope, config)) {
			let groups = data.groups.map((g) =>
				g.key === fromLane ? shifted(g, fromKey, -1) : g,
			);
			if (!hidden)
				groups = groups.some((g) => g.key === toLane)
					? groups.map((g) => (g.key === toLane ? shifted(g, to.id, 1) : g))
					: [
							...groups,
							{
								key: toLane ?? null,
								count: 1,
								sub: [{ key: to.id, count: 1 }],
							},
						];
			recount(key, data, {
				...data,
				total: hidden ? Math.max(0, data.total - 1) : data.total,
				groups,
			});
		}
	}
	return { entries, hidden };
}

/**
 * Undoes one move on every cache it touched, over whatever those caches hold now: another move on
 * its way keeps its own picture. A cache the move created (an empty column) goes away.
 */
export function rollbackMove(qc: QueryClient, snapshot: Snapshot): void {
	for (const [key, undo] of snapshot.entries) {
		const current = qc.getQueryData(key);
		const back = (undo as (c: unknown) => unknown)(current);
		// `setQueryData(undefined)` would keep the cache: it is removed instead.
		if (back === undefined) qc.removeQueries({ queryKey: key, exact: true });
		else qc.setQueryData(key, back);
	}
}

type FocusKind = "trigger" | "card" | "none";

const liOf = (taskId: string) =>
	document.querySelector<HTMLElement>(
		`li[data-task-id="${taskId}"]:not([data-overlay])`,
	);
/** The control of a card or row that holds the focus: its "Mover" button, or the card itself. */
const controlOf = (li: HTMLElement | null, kind: FocusKind) => {
	if (!li) return null;
	const trigger = li.querySelector<HTMLElement>("[data-move-trigger]");
	return kind === "card" && li.tabIndex >= 0 ? li : trigger;
};
const focusAnything = (el: HTMLElement | null) => {
	if (!el) return false;
	if (!el.hasAttribute("tabindex") && !/^(A|BUTTON|INPUT)$/.test(el.tagName))
		el.setAttribute("tabindex", "-1");
	el.focus();
	return true;
};

/**
 * A moved card is a new element once the screen shows it in its place, and whatever held the focus
 * went with the old one. This watches the page (not frames) for that change, once, and then:
 * the card is on screen again, so its control gets the focus (`kind`: the "Mover" button or the card
 * itself); it is gone (`leaves`: the filter hides where it went), so the next card, else the previous, else
 * the column heading, else the board. It only acts if the focus is nowhere (on the page, in the
 * closing menu or in the old card): a person who went elsewhere keeps it. Returns the cancel.
 */
export function followFocus(
	taskId: string,
	kind: FocusKind,
	leaves: boolean,
	/** Called once, whenever the watching ends (it did its job, gave up or was cancelled). */
	onStop: () => void = () => {},
): () => void {
	if (kind === "none") {
		onStop();
		return () => {};
	}
	const before = liOf(taskId);
	// The neighbours are asked now: afterwards the card and its place are gone.
	const sibling = (step: "nextElementSibling" | "previousElementSibling") => {
		for (let el = before?.[step] ?? null; el; el = (el as HTMLElement)[step]) {
			const id = (el as HTMLElement).dataset.taskId;
			if (id) return id;
		}
		return null;
	};
	const neighbours = [
		sibling("nextElementSibling"),
		sibling("previousElementSibling"),
	];
	// Its column, or on a board with lanes its lane.
	const columnId =
		before?.closest("section[id^='column-'], section[id^='lane-']")?.id ?? null;
	const nowhere = () => {
		const active = document.activeElement;
		return (
			!active ||
			active === document.body ||
			active.closest("[role='menu']") !== null ||
			(before?.contains(active) ?? false)
		);
	};
	let stopped = false;
	const stop = () => {
		if (stopped) return;
		stopped = true;
		observer.disconnect();
		clearTimeout(timer);
		onStop();
	};
	const toNeighbour = () => {
		for (const id of neighbours)
			if (id && focusAnything(controlOf(liOf(id), kind))) return;
		const column = columnId ? document.getElementById(columnId) : null;
		focusAnything(
			column?.querySelector<HTMLElement>("h2, h3") ??
				document.querySelector<HTMLElement>("section[aria-label]"),
		);
	};
	const check = () => {
		if (stopped || (before?.isConnected ?? false)) return;
		const now = liOf(taskId);
		// The card's two places are redrawn one after the other: until it is there, wait.
		if (!now && !leaves) return;
		stop();
		if (!nowhere()) return;
		if (now) focusAnything(controlOf(now, kind));
		else toNeighbour();
	};
	const observer = new MutationObserver(check);
	observer.observe(document.body, { childList: true, subtree: true });
	// A card that never comes back (it waits for the server's answer) leaves the focus to a neighbour;
	// a move that changes nothing on screen leaves nothing to follow.
	const timer = setTimeout(() => {
		if (stopped) return;
		stop();
		if (before && !before.isConnected && nowhere()) toNeighbour();
	}, 2000);
	return stop;
}

export interface MoveOptions {
	/** To the bottom of the column (manual order only). */
	atEnd?: boolean;
	/**
	 * What keeps the focus once the card is in its new place: its "Mover" button (the default, for
	 * the menu), the card itself (a keyboard drag) or nothing (a mouse drag).
	 */
	focus?: FocusKind;
	/** The caller already says it out loud (a drag announces its own drop). */
	silent?: boolean;
	/** On a board with lanes, the lane it goes to (left out: it stays in its lane). */
	lane?: string | null;
	/** Only the lane changes: the card keeps its status and its place in the manual order. */
	keepPlace?: boolean;
}

/** What a screen with draggable or movable tasks needs from a move. */
export interface BoardMover {
	/**
	 * Moves `task` to the column `toStatusId` (a status, or on the workspace's board a category):
	 * after `afterTaskId` (null = top of the column), or to the bottom with `{ atEnd: true }`; on a
	 * board with lanes also to `{ lane }`. The screen changes now; the requests go after (the lane
	 * first, then the place); a failure puts back this move alone.
	 */
	move(
		task: TaskSummaryDTO,
		toStatusId: string,
		afterTaskId: string | null,
		options?: MoveOptions,
	): void;
	/** Tasks whose move has not been answered yet. */
	pendingIds: ReadonlySet<string>;
	/** Whoever can move tasks on this screen (not a guest; on a project's board, an open project). */
	canMove: boolean;
	/** True when this task can move (its project is open and its column is known). */
	movable(task: TaskSummaryDTO): boolean;
	/** The column a task is in: its status, or on the workspace's board its category. */
	columnOf(task: TaskSummaryDTO): string;
	/**
	 * On the workspace's board in the manual order a place inside the card's own column is kept
	 * next to a card of its project (each project has its own order): true when that column (in
	 * `lane`, on a board with lanes) has none, so a move to a place there would change nothing.
	 */
	placeless(
		task: TaskSummaryDTO,
		toStatusId: string,
		lane?: string | null,
	): boolean;
	/**
	 * A place can be chosen in any column (a project's statuses). On the workspace's board a place
	 * is only chosen inside the card's own column: in another, its project picks the status and the
	 * card keeps its place in the project's order.
	 */
	placeAcross: boolean;
	/**
	 * While a card is in the air the changes other people make to its project wait (their events
	 * are applied once, when the returned function is called). A move holds by itself.
	 */
	hold(task?: TaskSummaryDTO): () => void;
}

/**
 * The workspace's board: its columns are the categories of status (each column's id is its
 * category), and each task keeps the statuses of its own project.
 */
export interface CategoryColumns {
	/** The categories in order, as columns. */
	columns: readonly StatusDTO[];
	/** Every status of the projects on the board, by id. */
	statuses: ReadonlyMap<string, StatusDTO>;
	/** The projects whose tasks can move: read by the person and not archived. */
	open: ReadonlySet<string>;
}

/**
 * The place a card gets inside its own category on the workspace's board, said the server's way:
 * next to the nearest card of its own project in the cell (`keepStatus`: the project-wide order,
 * whatever that card's status). Null when no card of its project is there to be next to.
 */
export function keepStatusPlace(
	cell: readonly TaskSummaryDTO[],
	task: TaskSummaryDTO,
	afterTaskId: string | null,
	atEnd: boolean,
): MoveTaskInput | null {
	if (atEnd) return { keepStatus: true, atEnd: true };
	const others = cell.filter((x) => x.id !== task.id);
	const at =
		afterTaskId === null
			? 0
			: others.findIndex((x) => x.id === afterTaskId) + 1;
	if (afterTaskId !== null && at === 0) return null;
	const own = (x: TaskSummaryDTO) => x.projectId === task.projectId;
	const above = others.slice(0, at).reverse().find(own);
	if (above) return { keepStatus: true, afterTaskId: above.id };
	const below = others.slice(at).find(own);
	return below ? { keepStatus: true, beforeTaskId: below.id } : null;
}

/** The loaded cards of one cell (or column) of this view, from the cache. */
function cellTasks(
	qc: QueryClient,
	scope: KeyScope,
	config: Config,
	cell: Cell,
): TaskSummaryDTO[] {
	const found = columnLists(qc, scope, config).find((l) =>
		isCell(l.cell, cell),
	);
	return found ? itemsOf(found.data) : [];
}

/**
 * Optimistic moves of tasks between the columns of a view (the board, or the list grouped by
 * status). Without the manual order a move only changes the status ({ statusId } alone: the task
 * keeps its place in the manual order) and the card takes its place from the view's own order.
 *
 * On a board with lanes a move can also change the lane: to a person's lane that person becomes the
 * primary assignee (assigned first when they were not), to "Sin asignar" everyone is taken off, to
 * an epic's lane the epic changes. That change is asked for first, then the status and place.
 *
 * With `categories` (the workspace's board) the columns are categories: another column sends
 * `statusCategory` (the server picks the first status of it in the task's project, and the card
 * shows that one meanwhile), and in the manual order a place inside the same column is sent with
 * `keepStatus` next to a card of the same project. Tasks of an archived project do not move.
 *
 * The searches are read again once no move is on its way: earlier, the server's picture would
 * undo that of a move still waiting for its answer.
 */
export function useBoardMove(
	scope: Scope,
	config: Pick<ViewConfig, "filter" | "sort" | "lanes">,
	categories?: CategoryColumns,
): BoardMover {
	const qc = useQueryClient();
	const t = useT();
	const toast = useToast();
	const warn = useWipToast();
	// The workspace role, for a workspace's board only; a project's asks its `rights`.
	const { isGuest, me } = useShell();
	const mutation = useMoveTask();
	const patchTask = usePatchTask();
	const laneField = laneFieldOf(
		config.lanes,
		categories ? WORKSPACE_LANES : PROJECT_LANES,
	);
	const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
	const inFlight = useRef(new Set<string>());
	const watchers = useRef(new Set<() => void>());
	const { filter, sort } = config;
	const project = scope.project;
	const rights = useProjectRights(project);
	const canMove = categories
		? // A workspace's board: its role says who may move at all; `categories.open`, which cards.
			!isGuest
		: !!project && rights.write && project.archivedAt === null;
	const columns = categories ? categories.columns : scope.statuses;
	const columnOf = useCallback(
		(task: TaskSummaryDTO) =>
			categories
				? (categories.statuses.get(task.statusId)?.category ?? "")
				: task.statusId,
		[categories],
	);
	const movable = useCallback(
		(task: TaskSummaryDTO) =>
			canMove &&
			(!categories ||
				(categories.open.has(task.projectId) &&
					categories.statuses.has(task.statusId))),
		[canMove, categories],
	);

	// The view whose cached searches a move changes.
	const view = useMemo<Config>(
		() => ({
			filter,
			sort,
			...(laneField ? { lanes: laneField } : {}),
			...(categories ? { columns: "statusCategory" as const } : {}),
		}),
		[filter, sort, laneField, categories],
	);
	const placeless = useCallback(
		(task: TaskSummaryDTO, toStatusId: string, lane?: string | null) => {
			if (!categories || !isManualOrder(sort)) return false;
			if (toStatusId !== columnOf(task)) return false;
			const fromLane = laneField ? laneKeyOf(task, laneField) : undefined;
			const toLane = laneField && lane !== undefined ? lane : fromLane;
			// Another lane is a change of its own, sent whatever the place.
			if (toLane !== fromLane) return false;
			const cell = cellTasks(qc, scope, view, {
				status: toStatusId,
				...(laneField ? { lane: toLane ?? null } : {}),
			});
			return !cell.some(
				(x) => x.id !== task.id && x.projectId === task.projectId,
			);
		},
		[categories, sort, columnOf, laneField, qc, scope, view],
	);

	// Nothing is followed once the screen is gone.
	useEffect(() => {
		const all = watchers.current;
		return () => {
			for (const stop of all) stop();
			all.clear();
		};
	}, []);
	const follow = useCallback(
		(taskId: string, kind: FocusKind, leaves = false) => {
			// Each watcher leaves the set when it ends: one is added per move.
			// A watch that ends at once (no focus to follow) is never kept.
			let ended = false;
			let stop: (() => void) | undefined;
			stop = followFocus(taskId, kind, leaves, () => {
				ended = true;
				if (stop) watchers.current.delete(stop);
			});
			if (!ended) watchers.current.add(stop);
		},
		[],
	);

	const move = useCallback<BoardMover["move"]>(
		(task, toStatusId, afterTaskId, options) => {
			const to = columns.find((s) => s.id === toStatusId);
			if (!movable(task) || !to) return;
			const fromKey = columnOf(task);
			const fromLane = laneField ? laneKeyOf(task, laneField) : undefined;
			const toLane =
				laneField && options?.lane !== undefined ? options.lane : fromLane;
			const lane =
				laneField && toLane !== fromLane
					? { field: laneField, key: toLane ?? null }
					: null;
			const keepPlace = options?.keepPlace === true;
			const manual = isManualOrder(sort);
			const sameColumn = to.id === fromKey;
			const atEnd = manual && options?.atEnd === true;
			const after = manual ? afterTaskId : null;
			// What is asked of the server for the column and the place (null: nothing).
			let request: MoveTaskInput | null;
			if (!categories) {
				// Without the manual order only the status travels; the place stays as it was.
				const place = !manual ? {} : atEnd ? { atEnd } : { afterTaskId: after };
				// A place is only asked for in the manual order; the status, when it changes.
				request =
					!sameColumn || (manual && !keepPlace)
						? { statusId: to.id, ...(keepPlace ? {} : place) }
						: null;
			} else if (!sameColumn) {
				// Another category: the task's project picks the status; the task keeps its place.
				request = { statusCategory: to.category };
			} else {
				// Its own category: a place in the project's order, next to a card of its project.
				request =
					manual && !keepPlace
						? keepStatusPlace(
								cellTasks(qc, scope, view, {
									status: to.id,
									...(laneField ? { lane: toLane ?? null } : {}),
								}),
								task,
								after,
								atEnd,
							)
						: null;
			}
			if (!lane && !request) {
				// Nowhere to keep the place it was given: said, rather than nothing happening.
				if (manual && !keepPlace && !atEnd && placeless(task, to.id, toLane))
					toast.show({
						title: t("board.ownProjectOnly", {
							ref: task.ref,
							status: to.name,
						}),
						tone: "info",
					});
				return;
			}
			const names = {
				people: scope.people,
				epics: scope.epics ?? [],
				projects: scope.projects,
			};
			// Where it went, as a person reads it: the column, and the lane on a board with lanes.
			const where = laneField
				? t("board.lanes.cell", {
						status: to.name,
						lane: laneName(laneField, toLane ?? null, names, t),
					})
				: to.name;
			// A lane the server would refuse (an epic into an epic, an inherited epic): said, not sent.
			const refusal = lane ? laneRefusal(task, lane.field, lane.key) : null;
			if (refusal) {
				toast.show({
					title: t("board.lanes.blocked", {
						ref: task.ref,
						place: where,
						reason: t(refusal),
					}),
					tone: "error",
				});
				return;
			}
			if (inFlight.current.has(task.id)) {
				toast.show({
					title: t("board.stillMoving", { ref: task.ref }),
					tone: "info",
				});
				return;
			}
			inFlight.current.add(task.id);
			setPendingIds(new Set(inFlight.current));
			// What other people do to this project waits for the answer: the card must not jump back.
			const release = holdProject(project?.id ?? task.projectId);
			const kind = options?.focus ?? "trigger";
			const finished = to.category === "done" || to.category === "canceled";
			// The status the card shows meanwhile: on the workspace's board, the one its project will pick.
			const statusId =
				categories && !sameColumn
					? (statusIn(categories.statuses, task, to.category) ?? task.statusId)
					: categories
						? task.statusId
						: to.id;
			void (async () => {
				let snapshot: Snapshot | undefined;
				let laneAsked = false;
				let laneDone = false;
				try {
					// A refetch under way would bring back the old picture over this one.
					await qc.cancelQueries({ queryKey: searchKeys.scope(scope) });
					snapshot = applyMove(qc, scope, view, {
						task,
						to,
						from: fromKey,
						statusId,
						...(atEnd
							? { atEnd }
							: keepPlace || (categories && !sameColumn)
								? { byRank: true }
								: { afterTaskId: after }),
						completedAt: finished ? (task.completedAt ?? Date.now()) : null,
						...(laneField ? { toLane: toLane ?? null } : {}),
						me: me.user.id,
					});
					follow(task.id, kind, snapshot.hidden);
					if (lane) {
						laneAsked = true;
						const changed = await patchTask.mutateAsync({
							id: task.id,
							...lanePatch(task, lane.field, lane.key),
						});
						warn(changed.warnings);
						laneAsked = false;
						laneDone = true;
					}
					if (request) {
						const answer = await mutation.mutateAsync({
							id: task.id,
							...request,
						});
						// A move into a full column is allowed; the server says so and the person is told.
						warn(answer?.warnings);
					}
					if (snapshot.hidden)
						toast.show({
							title: t("board.movedHidden", { ref: task.ref, status: where }),
							tone: "info",
						});
					else if (!options?.silent)
						announce(t("board.moved", { ref: task.ref, status: where }));
				} catch (error) {
					// Any failure (a refusal, a task that is gone, no network) puts this move back.
					if (snapshot) rollbackMove(qc, snapshot);
					follow(task.id, kind === "none" ? "card" : kind);
					const from = columns.find((s) => s.id === fromKey);
					if (lane && laneDone && from) {
						// The lane changed and the status did not: only the status goes back.
						applyMove(qc, scope, view, {
							task,
							to: from,
							from: fromKey,
							statusId: task.statusId,
							toLane: lane.key,
							byRank: true,
							me: me.user.id,
						});
						toast.show({
							title: t("board.lanes.partial", {
								ref: task.ref,
								lane: laneName(lane.field, lane.key, names, t),
								status: to.name,
							}),
							tone: "error",
						});
						return;
					}
					// A person who cannot be given tasks here: said by name.
					const field =
						error instanceof ApiError && error.code === "validation"
							? (error.details as { field?: string } | undefined)?.field
							: undefined;
					const refused =
						laneAsked &&
						lane?.field === "owner" &&
						lane.key !== null &&
						(field === "assigneeIds" || field === "primaryAssigneeId");
					toast.show({
						title:
							refused && lane
								? t("board.lanes.refused", {
										ref: task.ref,
										name: laneName("owner", lane.key, names, t),
									})
								: t("board.moveFailed", { ref: task.ref }),
						tone: "error",
					});
				} finally {
					inFlight.current.delete(task.id);
					setPendingIds(new Set(inFlight.current));
					// Read again once the last move is answered (see above).
					if (inFlight.current.size === 0)
						void invalidateTaskSearch(qc, project?.id);
					release();
				}
			})();
		},
		[
			columns,
			columnOf,
			movable,
			categories,
			view,
			placeless,
			sort,
			laneField,
			scope,
			project,
			qc,
			t,
			toast,
			warn,
			mutation,
			patchTask,
			me,
			follow,
		],
	);
	const projectId = project?.id;
	const hold = useCallback(
		(task?: TaskSummaryDTO) => {
			const id = projectId ?? task?.projectId;
			return id ? holdProject(id) : () => {};
		},
		[projectId],
	);
	return {
		move,
		pendingIds,
		canMove,
		movable,
		columnOf,
		placeless,
		placeAcross: !categories,
		hold,
	};
}

/**
 * The status a task gets in `category`, as the server picks it: its own when it is already of that
 * category, else the first of that category (by position) in its project. Undefined when unknown.
 */
export function statusIn(
	statuses: ReadonlyMap<string, StatusDTO>,
	task: Pick<TaskSummaryDTO, "statusId" | "projectId">,
	category: StatusDTO["category"],
): string | undefined {
	const own = statuses.get(task.statusId);
	if (own?.category === category) return own.id;
	let first: StatusDTO | undefined;
	for (const status of statuses.values())
		if (
			status.projectId === task.projectId &&
			status.category === category &&
			(!first || status.position < first.position)
		)
			first = status;
	return first?.id;
}
