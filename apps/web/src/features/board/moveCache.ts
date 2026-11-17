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
import { useCallback, useEffect, useRef, useState } from "react";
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
} from "./lanes";

type KeyScope = Pick<Scope, "workspace" | "project">;
/** The view a move is drawn in: its filter, its order and, on a board with lanes, their field. */
type Config = Pick<ViewConfig, "filter" | "sort"> & { lanes?: LaneField };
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
	/** On a board with lanes, the lane it goes to (left out: it stays in its lane). */
	toLane?: string | null;
	/** It keeps its place in the manual order: it lands where its rank says (the lane menu). */
	byRank?: boolean;
	/** Who is looking: the "me" of a person filter. */
	me?: string;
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

/**
 * Where a card is: a status column of a board without lanes (`lane` left out), or one cell, the
 * column of a lane (`lane` null for the lane without a value).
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
function cellOf(within: Level | Level[] | null, lanes: LaneField | undefined) {
	if (lanes === undefined)
		return within && !Array.isArray(within) && within.field === "status"
			? ({ status: within.key ?? "" } satisfies Cell)
			: null;
	if (!Array.isArray(within) || within.length !== 2) return null;
	const [lane, column] = within;
	return lane?.field === lanes && column?.field === "status"
		? ({ lane: lane.key, status: column.key ?? "" } satisfies Cell)
		: null;
}

/** The search of one cell (or column) of this view. */
const withinOf = (cell: Cell, lanes: LaneField | undefined): WithinPath =>
	lanes === undefined
		? { field: "status", key: cell.status }
		: [
				{ field: lanes, key: cell.lane ?? null },
				{ field: "status", key: cell.status },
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
		const cell = opts ? cellOf(opts.within, config.lanes) : null;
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
 * per status (the columns), or per lane and then status (the cells).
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
	countsBy(qc, scope, config, "status");
const laneCounts = (qc: QueryClient, scope: KeyScope, config: Config) =>
	config.lanes ? countsBy(qc, scope, config, config.lanes, "status") : [];

/** One lane's group of the two-level counts with `delta` tasks more in `statusId`. */
function shifted(
	group: TaskCountsDTO["groups"][number],
	statusId: string,
	delta: number,
): TaskCountsDTO["groups"][number] {
	const sub = group.sub ?? [];
	return {
		...group,
		count: Math.max(0, group.count + delta),
		sub: sub.some((s) => s.key === statusId)
			? sub.map((s) =>
					s.key === statusId
						? { ...s, count: Math.max(0, s.count + delta) }
						: s,
				)
			: [...sub, { key: statusId, count: Math.max(0, delta) }],
	};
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
 * Makes the screen show the move before the server answers. In every status column of the scope
 * (asked with this view's filter and sort) the card leaves its column and, in manual order, enters
 * the target at its place when that place is loaded; a column without pages, a neighbour that is
 * not loaded or another order change only the counts (the settled move refreshes the column). The
 * counts per status follow. Nothing is touched for any other filter, sort or scope.
 *
 * On a board with lanes the same happens to the cells (a lane's column): the card can change lane
 * and column at once, it reads as it will in its new lane (its person or epic), and the counts of
 * both levels (per lane and per lane and column) follow too.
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
	const lanes = config.lanes;
	const fromLane = lanes ? laneKeyOf(task, lanes) : undefined;
	const toLane = lanes && move.toLane !== undefined ? move.toLane : fromLane;
	const laneChanges = lanes !== undefined && toLane !== fromLane;
	let moved: TaskSummaryDTO = {
		...task,
		statusId: to.id,
		completedAt:
			move.completedAt !== undefined ? move.completedAt : task.completedAt,
	};
	if (lanes && laneChanges) moved = inLane(moved, lanes, toLane ?? null);
	const from: Cell = lanes
		? { status: task.statusId, lane: fromLane }
		: { status: task.statusId };
	const target: Cell = lanes
		? { status: to.id, lane: toLane }
		: { status: to.id };
	const sameColumn = to.id === task.statusId;
	const sameCell = sameColumn && !laneChanges;
	const manual = isManualOrder(config.sort);
	const hidden =
		(!sameColumn && hidesStatus(config.filter, to)) ||
		(laneChanges && hidesLane(config.filter, moved, move.me));

	for (const { key, data, cell } of columnLists(qc, scope, config)) {
		if (sameCell) {
			if (!isCell(cell, target) || !manual) continue;
			const next = inserted(without(data, task.id), moved, move);
			if (next) set(key, data, next);
		} else if (isCell(cell, from)) {
			set(key, data, withTotal(without(data, task.id), -1));
		} else if (isCell(cell, target) && !hidden) {
			const placed = manual ? inserted(data, moved, move) : null;
			set(key, data, withTotal(placed ?? data, 1));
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
				searchKeys.list(scope, config, withinOf(target, lanes)),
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
			);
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
	} else if (hidden) {
		// Same column, but the new lane is filtered out: the column holds one task less.
		for (const { key, data } of statusCounts(qc, scope, config)) {
			set(key, data, {
				...data,
				total: Math.max(0, data.total - 1),
				groups: data.groups.map((g) =>
					g.key === task.statusId
						? { ...g, count: Math.max(0, g.count - 1) }
						: g,
				),
			});
		}
	}

	if (lanes && !sameCell) {
		for (const { key, data } of laneCounts(qc, scope, config)) {
			let groups = data.groups.map((g) =>
				g.key === fromLane ? shifted(g, task.statusId, -1) : g,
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
			set(key, data, {
				...data,
				total: hidden ? Math.max(0, data.total - 1) : data.total,
				groups,
			});
		}
	}
	return { entries, hidden };
}

/** Puts every cache `applyMove` touched back exactly as it was. */
export function rollbackMove(qc: QueryClient, snapshot: Snapshot): void {
	for (const [key, data] of snapshot.entries) {
		// A cache the move created (an empty column) goes away; `setQueryData(undefined)` would keep it.
		if (data === undefined) qc.removeQueries({ queryKey: key, exact: true });
		else qc.setQueryData(key, data);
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
	 * Moves `task` to `toStatusId`: after `afterTaskId` (null = top of the column), or to the bottom
	 * with `{ atEnd: true }`; on a board with lanes also to `{ lane }`. The screen changes now; the
	 * requests go after (the lane first, then the place); any failure puts it back.
	 */
	move(
		task: TaskSummaryDTO,
		toStatusId: string,
		afterTaskId: string | null,
		options?: MoveOptions,
	): void;
	/** Tasks whose move has not been answered yet. */
	pendingIds: ReadonlySet<string>;
	/** Whoever can write in an open project (not a guest, not archived, one project). */
	canMove: boolean;
	/**
	 * While a card is in the air the changes other people make to the project wait (their events
	 * are applied once, when the returned function is called). A move holds by itself.
	 */
	hold(): () => void;
}

/**
 * Optimistic moves of tasks between the status columns of a view (the board, or the list grouped by
 * status). Without the manual order a move only changes the status ({ statusId } alone: the task
 * keeps its place in the manual order) and the card takes its place from the view's own order.
 *
 * On a board with lanes a move can also change the lane: to a person's lane that person becomes the
 * primary assignee (assigned first when they were not), to "Sin asignar" everyone is taken off, to
 * an epic's lane the epic changes. That change is asked for first, then the status and place.
 */
export function useBoardMove(
	scope: Scope,
	config: Pick<ViewConfig, "filter" | "sort" | "lanes">,
): BoardMover {
	const qc = useQueryClient();
	const t = useT();
	const toast = useToast();
	const warn = useWipToast();
	const { isGuest, me } = useShell();
	const mutation = useMoveTask();
	const patchTask = usePatchTask();
	const laneField = laneFieldOf(config.lanes);
	const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
	const inFlight = useRef(new Set<string>());
	const watchers = useRef(new Set<() => void>());
	const { filter, sort } = config;
	const project = scope.project;
	const canMove = !!project && !isGuest && project.archivedAt === null;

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
			const to = scope.statuses.find((s) => s.id === toStatusId);
			if (!canMove || !to) return;
			const fromLane = laneField ? laneKeyOf(task, laneField) : undefined;
			const toLane =
				laneField && options?.lane !== undefined ? options.lane : fromLane;
			const lane =
				laneField && toLane !== fromLane
					? { field: laneField, key: toLane ?? null }
					: null;
			const keepPlace = options?.keepPlace === true;
			const manual = isManualOrder(sort);
			// A place is only asked for in the manual order; the status, when it changes.
			const placed = to.id !== task.statusId || (manual && !keepPlace);
			if (!lane && !placed) return;
			const names = { people: scope.people, epics: scope.epics ?? [] };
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
			const release = project ? holdProject(project.id) : () => {};
			const view = { filter, sort, ...(laneField ? { lanes: laneField } : {}) };
			const atEnd = manual && options?.atEnd === true;
			const after = manual ? afterTaskId : null;
			// Without the manual order only the status travels; the place stays as it was.
			const place = !manual ? {} : atEnd ? { atEnd } : { afterTaskId: after };
			const kind = options?.focus ?? "trigger";
			const finished = to.category === "done" || to.category === "canceled";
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
						...(atEnd
							? { atEnd }
							: keepPlace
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
					if (placed) {
						const answer = await mutation.mutateAsync({
							id: task.id,
							statusId: to.id,
							...(keepPlace ? {} : place),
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
					// Any failure (a refusal, a task that is gone, no network) shows the old picture.
					if (snapshot) rollbackMove(qc, snapshot);
					follow(task.id, kind === "none" ? "card" : kind);
					const from = scope.statuses.find((s) => s.id === task.statusId);
					if (lane && laneDone && from) {
						// The lane changed and the status did not: only the status goes back.
						applyMove(qc, scope, view, {
							task,
							to: from,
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
					void invalidateTaskSearch(qc, project?.id);
					release();
				}
			})();
		},
		[
			canMove,
			filter,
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
		() => (projectId ? holdProject(projectId) : () => {}),
		[projectId],
	);
	return { move, pendingIds, canMove, hold };
}
