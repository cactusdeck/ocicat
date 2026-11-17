import type {
	SearchTasksDTO,
	TaskCountsDTO,
	TaskFilter,
	TaskSort,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { searchKeys } from "../../api/search";
import {
	makeProject,
	makeStatus,
	makeStatuses,
	makeTask,
	makeWorkspace,
} from "../../testing/fixtures";
import {
	applyMove,
	hidesStatus,
	isManualOrder,
	keepStatusPlace,
	rollbackMove,
	statusIn,
} from "./moveCache";

const project = { ...makeProject(), statuses: makeStatuses("p1") } as never;
const scope = { workspace: makeWorkspace(), project };
const statuses = makeStatuses("p1");
const byName = (name: string) => {
	const found = statuses.find((s) => s.name === name);
	if (!found) throw new Error(name);
	return found;
};
const todo = byName("Por hacer");
const doing = byName("En curso");
const review = byName("En revisión");
const done = byName("Hecho");

const NO_FILTER: TaskFilter = { conditions: [] };
const MANUAL: TaskSort = { field: "rank", dir: "asc" };
const config = { filter: NO_FILTER, sort: MANUAL };

const t = (n: number, statusId: string) =>
	makeTask({ number: n, statusId, title: `T${n}` });

type Pages = InfiniteData<SearchTasksDTO, string | null>;
const pages = (
	groups: TaskSummaryDTO[][],
	total: number,
	more = false,
): Pages => ({
	pageParams: groups.map((_, i) => (i === 0 ? null : `c${i}`)),
	pages: groups.map((items, i) => ({
		items,
		total,
		scopeTotal: 99,
		nextCursor: more || i < groups.length - 1 ? `c${i + 1}` : null,
	})),
});
const counts = (c: Record<string, number>, total?: number): TaskCountsDTO => ({
	total: total ?? Object.values(c).reduce((a, b) => a + b, 0),
	scopeTotal: 99,
	groups: Object.entries(c).map(([key, count]) => ({ key, count })),
});

function seed(
	qc: QueryClient,
	columns: Record<string, Pages>,
	c: TaskCountsDTO,
	cfg = config,
) {
	for (const [statusId, data] of Object.entries(columns))
		qc.setQueryData(
			searchKeys.list(scope, cfg, { field: "status", key: statusId }),
			data,
		);
	qc.setQueryData(searchKeys.counts(scope, cfg.filter, "status"), c);
}
const titles = (qc: QueryClient, statusId: string, cfg = config) =>
	(
		qc.getQueryData<Pages>(
			searchKeys.list(scope, cfg, { field: "status", key: statusId }),
		)?.pages ?? []
	).map((p) => p.items.map((i) => i.title));
const totals = (qc: QueryClient, statusId: string) =>
	qc
		.getQueryData<Pages>(
			searchKeys.list(scope, config, { field: "status", key: statusId }),
		)
		?.pages.map((p) => p.total);
const countOf = (qc: QueryClient, statusId: string) =>
	qc
		.getQueryData<TaskCountsDTO>(searchKeys.counts(scope, NO_FILTER, "status"))
		?.groups.find((g) => g.key === statusId)?.count;

const a = t(1, todo.id);
const b = t(2, todo.id);
const c = t(3, todo.id);
const x = t(4, doing.id);
const y = t(5, doing.id);

function board(extra: Partial<Record<string, Pages>> = {}) {
	const qc = new QueryClient();
	seed(
		qc,
		{
			[todo.id]: pages([[a, b, c]], 3),
			[doing.id]: pages([[x, y]], 2),
			...extra,
		} as Record<string, Pages>,
		counts({ [todo.id]: 3, [doing.id]: 2, [review.id]: 0, [done.id]: 0 }),
	);
	return qc;
}

describe("applyMove", () => {
	it("moves inside the same column after a card and to the top", () => {
		const qc = board();
		applyMove(qc, scope, config, { task: c, to: todo, afterTaskId: a.id });
		expect(titles(qc, todo.id)).toEqual([["T1", "T3", "T2"]]);
		applyMove(qc, scope, config, { task: b, to: todo, afterTaskId: null });
		expect(titles(qc, todo.id)).toEqual([["T2", "T1", "T3"]]);
		expect(countOf(qc, todo.id)).toBe(3);
		expect(totals(qc, todo.id)).toEqual([3]);
	});

	it("moves to the end of the same column when every page is loaded", () => {
		const qc = board();
		applyMove(qc, scope, config, { task: a, to: todo, atEnd: true });
		expect(titles(qc, todo.id)).toEqual([["T2", "T3", "T1"]]);
	});

	it("moves to another column in place, and changes the counts and totals", () => {
		const qc = board();
		const snap = applyMove(qc, scope, config, {
			task: b,
			to: doing,
			afterTaskId: x.id,
		});
		expect(titles(qc, todo.id)).toEqual([["T1", "T3"]]);
		expect(titles(qc, doing.id)).toEqual([["T4", "T2", "T5"]]);
		const moved = qc
			.getQueryData<Pages>(
				searchKeys.list(scope, config, { field: "status", key: doing.id }),
			)
			?.pages[0]?.items.find((i) => i.id === b.id);
		expect(moved?.statusId).toBe(doing.id);
		expect(countOf(qc, todo.id)).toBe(2);
		expect(countOf(qc, doing.id)).toBe(3);
		expect(totals(qc, todo.id)).toEqual([2]);
		expect(totals(qc, doing.id)).toEqual([3]);
		expect(snap.hidden).toBe(false);
	});

	it("puts the card on top of another column, and at its end when it is fully loaded", () => {
		const qc = board();
		applyMove(qc, scope, config, { task: a, to: doing, afterTaskId: null });
		expect(titles(qc, doing.id)).toEqual([["T1", "T4", "T5"]]);
		applyMove(qc, scope, config, { task: b, to: doing, atEnd: true });
		expect(titles(qc, doing.id)).toEqual([["T1", "T4", "T5", "T2"]]);
	});

	it("only changes the counts when a target column with cards has no pages loaded", () => {
		const qc = board();
		qc.removeQueries({
			queryKey: searchKeys.list(scope, config, {
				field: "status",
				key: doing.id,
			}),
		});
		applyMove(qc, scope, config, { task: a, to: doing, afterTaskId: null });
		expect(titles(qc, todo.id)).toEqual([["T2", "T3"]]);
		expect(
			qc.getQueryData(
				searchKeys.list(scope, config, { field: "status", key: doing.id }),
			),
		).toBeUndefined();
		expect(countOf(qc, todo.id)).toBe(2);
		expect(countOf(qc, doing.id)).toBe(3);
	});

	it("puts the card into a column the counts say is empty, though it was never asked for", () => {
		const qc = board();
		expect(
			qc.getQueryData(
				searchKeys.list(scope, config, { field: "status", key: review.id }),
			),
		).toBeUndefined();
		const snap = applyMove(qc, scope, config, {
			task: a,
			to: review,
			afterTaskId: null,
		});
		expect(titles(qc, review.id)).toEqual([["T1"]]);
		expect(totals(qc, review.id)).toEqual([1]);
		expect(countOf(qc, review.id)).toBe(1);
		// A refusal takes the column back to "never asked for", not to a column holding the card.
		rollbackMove(qc, snap);
		expect(
			qc.getQueryData(
				searchKeys.list(scope, config, { field: "status", key: review.id }),
			),
		).toBeUndefined();
		expect(titles(qc, todo.id)).toEqual([["T1", "T2", "T3"]]);
		expect(countOf(qc, review.id)).toBe(0);
	});

	it("does not place a card after a neighbour that is not loaded, nor at the end of a partial column", () => {
		const qc = board({ [doing.id]: pages([[x, y]], 80, true) });
		applyMove(qc, scope, config, { task: a, to: doing, afterTaskId: "t999" });
		expect(titles(qc, doing.id)).toEqual([["T4", "T5"]]);
		applyMove(qc, scope, config, { task: b, to: doing, atEnd: true });
		expect(titles(qc, doing.id)).toEqual([["T4", "T5"]]);
		expect(totals(qc, doing.id)).toEqual([82]);
		expect(countOf(qc, doing.id)).toBe(4);
	});

	it("finds the neighbour on a later page", () => {
		const qc = board({ [doing.id]: pages([[x], [y]], 2) });
		applyMove(qc, scope, config, { task: a, to: doing, afterTaskId: y.id });
		expect(titles(qc, doing.id)).toEqual([["T4"], ["T5", "T1"]]);
	});

	it("leaves a same-column move alone when its place cannot be known", () => {
		const qc = board({ [todo.id]: pages([[a, b, c]], 40, true) });
		const snap = applyMove(qc, scope, config, {
			task: a,
			to: todo,
			atEnd: true,
		});
		expect(titles(qc, todo.id)).toEqual([["T1", "T2", "T3"]]);
		expect(snap.entries).toEqual([]);
	});

	it("with another order, the card leaves its column and the target is not touched", () => {
		const byPriority: TaskSort = { field: "priority", dir: "desc" };
		const cfg = { filter: NO_FILTER, sort: byPriority };
		const qc = new QueryClient();
		seed(
			qc,
			{ [todo.id]: pages([[a, b]], 2), [doing.id]: pages([[x]], 1) },
			counts({ [todo.id]: 2, [doing.id]: 1 }),
			cfg,
		);
		expect(isManualOrder(byPriority)).toBe(false);
		applyMove(qc, scope, cfg, { task: a, to: doing, afterTaskId: null });
		expect(titles(qc, todo.id, cfg)).toEqual([["T2"]]);
		expect(titles(qc, doing.id, cfg)).toEqual([["T4"]]);
		const total = qc.getQueryData<TaskCountsDTO>(
			searchKeys.counts(scope, NO_FILTER, "status"),
		);
		expect(total?.groups.find((g) => g.key === doing.id)?.count).toBe(2);
		// A same-column move changes nothing.
		const same = applyMove(qc, scope, cfg, {
			task: b,
			to: todo,
			afterTaskId: null,
		});
		expect(same.entries).toEqual([]);
	});

	it("with a filter that hides the destination, the card leaves and the total drops", () => {
		const filter: TaskFilter = {
			conditions: [
				{ field: "statusCategory", op: "is", values: ["unstarted", "started"] },
			],
		};
		const cfg = { filter, sort: MANUAL };
		const qc = new QueryClient();
		seed(
			qc,
			{ [todo.id]: pages([[a, b]], 2), [done.id]: pages([], 0) },
			counts({ [todo.id]: 2, [done.id]: 0 }),
			cfg,
		);
		const snap = applyMove(qc, scope, cfg, {
			task: a,
			to: done,
			afterTaskId: null,
		});
		expect(snap.hidden).toBe(true);
		expect(titles(qc, todo.id, cfg)).toEqual([["T2"]]);
		const after = qc.getQueryData<TaskCountsDTO>(
			searchKeys.counts(scope, filter, "status"),
		);
		expect(after?.total).toBe(1);
		expect(after?.groups.find((g) => g.key === todo.id)?.count).toBe(1);
		expect(after?.groups.find((g) => g.key === done.id)?.count).toBe(0);
	});

	it("takes completedAt from the move", () => {
		const qc = board();
		applyMove(qc, scope, config, {
			task: a,
			to: doing,
			afterTaskId: null,
			completedAt: 5,
		});
		const moved = qc.getQueryData<Pages>(
			searchKeys.list(scope, config, { field: "status", key: doing.id }),
		)?.pages[0]?.items[0];
		expect(moved?.completedAt).toBe(5);
	});

	it("leaves other filters' and scopes' caches alone", () => {
		const qc = board();
		const other: TaskFilter = {
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		};
		const key = searchKeys.list(
			scope,
			{ filter: other, sort: MANUAL },
			{ field: "status", key: todo.id },
		);
		const data = pages([[a]], 1);
		qc.setQueryData(key, data);
		applyMove(qc, scope, config, { task: a, to: doing, afterTaskId: null });
		expect(qc.getQueryData(key)).toStrictEqual(data);
	});
});

describe("followFocus", () => {
	it("tells when it ends, once, so the owner can forget it", async () => {
		const { followFocus } = await import("./moveCache");
		vi.useFakeTimers();
		try {
			const ended = vi.fn();
			const stop = followFocus("nobody", "card", false, ended);
			expect(ended).not.toHaveBeenCalled();
			vi.advanceTimersByTime(2100);
			expect(ended).toHaveBeenCalledTimes(1);
			stop();
			expect(ended).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("followFocus without a focus to follow", () => {
	it("reports the end at once, so a mouse drag leaves nothing in the watchers", async () => {
		const { followFocus } = await import("./moveCache");
		const ended = vi.fn();
		followFocus("nobody", "none", false, ended);
		expect(ended).toHaveBeenCalledTimes(1);
	});
});

describe("rollbackMove", () => {
	it("leaves every cache as it was", () => {
		const qc = board();
		const before = qc
			.getQueryCache()
			.getAll()
			.map((q) => [q.queryKey, q.state.data] as const);
		const snap = applyMove(qc, scope, config, {
			task: b,
			to: doing,
			afterTaskId: x.id,
		});
		expect(snap.entries.length).toBeGreaterThan(0);
		rollbackMove(qc, snap);
		for (const [key, data] of before)
			expect(qc.getQueryData(key)).toStrictEqual(data);
	});
});

describe("rollbackMove with two moves on their way", () => {
	it("puts back only its own move: the other card keeps the place it was drawn in", () => {
		const qc = board();
		const first = applyMove(qc, scope, config, {
			task: a,
			to: doing,
			afterTaskId: x.id,
		});
		applyMove(qc, scope, config, { task: c, to: doing, afterTaskId: null });
		expect(titles(qc, todo.id)).toEqual([["T2"]]);
		expect(titles(qc, doing.id)).toEqual([["T3", "T4", "T1", "T5"]]);
		rollbackMove(qc, first);
		// T1 is back after nobody (it was first); T3 is still where its own move put it.
		expect(titles(qc, todo.id)).toEqual([["T1", "T2"]]);
		expect(titles(qc, doing.id)).toEqual([["T3", "T4", "T5"]]);
		expect(totals(qc, todo.id)).toEqual([2]);
		expect(totals(qc, doing.id)).toEqual([3]);
		expect(countOf(qc, todo.id)).toBe(2);
		expect(countOf(qc, doing.id)).toBe(3);
	});

	it("a reorder inside a column goes back after its old neighbour, wherever that is now", () => {
		const qc = board();
		const first = applyMove(qc, scope, config, {
			task: c,
			to: todo,
			afterTaskId: null,
		});
		expect(titles(qc, todo.id)).toEqual([["T3", "T1", "T2"]]);
		applyMove(qc, scope, config, { task: a, to: doing, afterTaskId: null });
		rollbackMove(qc, first);
		expect(titles(qc, todo.id)).toEqual([["T2", "T3"]]);
		expect(titles(qc, doing.id)).toEqual([["T1", "T4", "T5"]]);
	});
});

describe("hidesStatus", () => {
	const filter = (
		field: "status" | "statusCategory",
		op: "is" | "is_not",
		values: string[],
	): TaskFilter => ({
		conditions: [{ field, op, values }],
	});
	it("reads status and category conditions", () => {
		expect(hidesStatus(NO_FILTER, done)).toBe(false);
		expect(hidesStatus(filter("status", "is", [todo.id]), done)).toBe(true);
		expect(hidesStatus(filter("status", "is", [done.id]), done)).toBe(false);
		expect(hidesStatus(filter("status", "is_not", [done.id]), done)).toBe(true);
		expect(hidesStatus(filter("statusCategory", "is", ["done"]), done)).toBe(
			false,
		);
		expect(
			hidesStatus(filter("statusCategory", "is_not", ["done"]), done),
		).toBe(true);
		expect(
			hidesStatus(
				{ conditions: [{ field: "priority", op: "is", values: ["high"] }] },
				done,
			),
		).toBe(false);
	});
});

describe("applyMove on a board with lanes (lane × column cells)", () => {
	const lanes = { filter: NO_FILTER, sort: MANUAL, lanes: "owner" } as const;
	const own = (
		n: number,
		statusId: string,
		people: string[],
		primary?: string,
	) =>
		makeTask({
			number: n,
			statusId,
			title: `T${n}`,
			assigneeIds: people,
			primaryAssigneeId: primary ?? null,
		});
	const cell = (lane: string | null, statusId: string) =>
		searchKeys.list(scope, lanes, [
			{ field: "owner", key: lane },
			{ field: "status", key: statusId },
		]);
	const laneCounts = () =>
		qcData<TaskCountsDTO>(
			searchKeys.counts(scope, NO_FILTER, "owner", "status"),
		);
	let qcRef: QueryClient;
	const qcData = <T>(key: readonly unknown[]) => qcRef.getQueryData<T>(key);
	const cellTitles = (lane: string | null, statusId: string) =>
		(qcData<Pages>(cell(lane, statusId))?.pages ?? []).map((p) =>
			p.items.map((i) => i.title),
		);
	const sub = (lane: string | null) =>
		Object.fromEntries(
			(laneCounts()?.groups.find((g) => g.key === lane)?.sub ?? []).map((s) => [
				s.key,
				s.count,
			]),
		);

	// Ana (u1): T1 to do (assigned to Ana and Beto, Ana first), T2 doing. Beto (u2): T3 to do.
	const t1 = own(1, todo.id, ["u1", "u2"]);
	const t2 = own(2, doing.id, ["u1"]);
	const t3 = own(3, todo.id, ["u2"]);
	const t4 = own(4, todo.id, []);
	function lanesBoard() {
		const qc = new QueryClient();
		qcRef = qc;
		qc.setQueryData(cell("u1", todo.id), pages([[t1]], 1));
		qc.setQueryData(cell("u1", doing.id), pages([[t2]], 1));
		qc.setQueryData(cell("u2", todo.id), pages([[t3]], 1));
		qc.setQueryData(cell(null, todo.id), pages([[t4]], 1));
		qc.setQueryData(
			searchKeys.counts(scope, NO_FILTER, "status"),
			counts({ [todo.id]: 3, [doing.id]: 1, [review.id]: 0, [done.id]: 0 }),
		);
		qc.setQueryData(searchKeys.counts(scope, NO_FILTER, "owner", "status"), {
			total: 4,
			scopeTotal: 99,
			groups: [
				{
					key: "u1",
					count: 2,
					sub: [
						{ key: todo.id, count: 1 },
						{ key: doing.id, count: 1 },
					],
				},
				{ key: "u2", count: 1, sub: [{ key: todo.id, count: 1 }] },
				{ key: null, count: 1, sub: [{ key: todo.id, count: 1 }] },
			],
		} satisfies TaskCountsDTO);
		return qc;
	}

	it("moves a card to another lane and column at once: the card becomes Beto's, the counts of both levels follow", () => {
		const qc = lanesBoard();
		const snap = applyMove(qc, scope, lanes, {
			task: t1,
			to: doing,
			toLane: "u2",
			afterTaskId: null,
		});
		expect(cellTitles("u1", todo.id)).toEqual([[]]);
		expect(cellTitles("u2", doing.id)).toEqual([["T1"]]);
		const moved = qcData<Pages>(cell("u2", doing.id))?.pages[0]?.items[0];
		expect(moved?.statusId).toBe(doing.id);
		expect(moved?.primaryAssigneeId).toBe("u2");
		expect(moved?.assigneeIds).toEqual(["u1", "u2"]);
		expect(sub("u1")).toEqual({ [todo.id]: 0, [doing.id]: 1 });
		expect(sub("u2")).toEqual({ [todo.id]: 1, [doing.id]: 1 });
		expect(laneCounts()?.groups.map((g) => g.count)).toEqual([1, 2, 1]);
		expect(countOf(qc, todo.id)).toBe(2);
		expect(countOf(qc, doing.id)).toBe(2);
		rollbackMove(qc, snap);
		expect(cellTitles("u1", todo.id)).toEqual([["T1"]]);
		expect(qcData(cell("u2", doing.id))).toBeUndefined();
		expect(sub("u2")).toEqual({ [todo.id]: 1 });
	});

	it("moving to another lane in the same column changes the lane counts, not the column's", () => {
		const qc = lanesBoard();
		applyMove(qc, scope, lanes, {
			task: t3,
			to: todo,
			toLane: "u1",
			afterTaskId: t1.id,
		});
		expect(cellTitles("u1", todo.id)).toEqual([["T1", "T3"]]);
		expect(cellTitles("u2", todo.id)).toEqual([[]]);
		expect(countOf(qc, todo.id)).toBe(3);
		expect(sub("u1")).toEqual({ [todo.id]: 2, [doing.id]: 1 });
		expect(sub("u2")).toEqual({ [todo.id]: 0 });
	});

	it("to 'Sin asignar' the card loses its people", () => {
		lanesBoard();
		applyMove(qcRef, scope, lanes, {
			task: t3,
			to: todo,
			toLane: null,
			afterTaskId: null,
		});
		const moved = qcData<Pages>(cell(null, todo.id))?.pages[0]?.items[0];
		expect(moved?.title).toBe("T3");
		expect(moved?.assigneeIds).toEqual([]);
		expect(moved?.primaryAssigneeId).toBeNull();
	});

	it("a move that keeps its place (the lane menu) finds it by rank in the target cell", () => {
		const qc = lanesBoard();
		const t0 = own(0, todo.id, ["u2"]);
		qc.setQueryData(cell("u2", todo.id), pages([[t0, t3]], 2));
		applyMove(qc, scope, lanes, {
			task: t1,
			to: todo,
			toLane: "u2",
			byRank: true,
		});
		expect(cellTitles("u2", todo.id)).toEqual([["T0", "T1", "T3"]]);
	});

	it("an epic lane sets the card's epic", () => {
		const qc = new QueryClient();
		qcRef = qc;
		const epics = { filter: NO_FILTER, sort: MANUAL, lanes: "epic" } as const;
		const key = (lane: string | null) =>
			searchKeys.list(scope, epics, [
				{ field: "epic", key: lane },
				{ field: "status", key: todo.id },
			]);
		const task = makeTask({ number: 7, statusId: todo.id, title: "T7" });
		qc.setQueryData(key(null), pages([[task]], 1));
		qc.setQueryData(key("e1"), pages([[]], 0));
		applyMove(qc, scope, epics, {
			task,
			to: todo,
			toLane: "e1",
			afterTaskId: null,
		});
		expect(qcData<Pages>(key("e1"))?.pages[0]?.items[0]?.epicId).toBe("e1");
	});

	it("leaves the caches of the board without lanes alone, and those of the other lane kind", () => {
		const qc = lanesBoard();
		const plain = searchKeys.list(scope, config, {
			field: "status",
			key: todo.id,
		});
		const data = pages([[t1, t3, t4]], 3);
		qc.setQueryData(plain, data);
		applyMove(qc, scope, lanes, {
			task: t1,
			to: todo,
			toLane: "u2",
			afterTaskId: null,
		});
		expect(qc.getQueryData(plain)).toStrictEqual(data);
	});
});

describe("the workspace's board", () => {
	const other = (n: number) =>
		makeTask({ number: n, id: `o${n}`, projectId: "p2" });
	const p1 = (n: number) => makeTask({ number: n });
	it("keepStatusPlace: next to the nearest card of the same project, above first, else below", () => {
		const [a1, o2, a3, o4] = [p1(1), other(2), p1(3), other(4)];
		const cell = [a1, o2, a3, o4];
		// a3 dropped after o4 (the end): the nearest card of PUL above is a1.
		expect(keepStatusPlace(cell, a3, o4.id, false)).toEqual({
			keepStatus: true,
			afterTaskId: a1.id,
		});
		// a1 dropped at the top of the cell... it is already first of PUL: before a3 is its place.
		expect(keepStatusPlace(cell, a1, null, false)).toEqual({
			keepStatus: true,
			beforeTaskId: a3.id,
		});
		// o4 dropped at the top: no card of OPS above, o2 below.
		expect(keepStatusPlace(cell, o4, null, false)).toEqual({
			keepStatus: true,
			beforeTaskId: o2.id,
		});
		// Alone of its project in the cell: nothing to be next to.
		expect(keepStatusPlace([a1, o2], o2, a1.id, false)).toBeNull();
		expect(keepStatusPlace(cell, a1, null, true)).toEqual({
			keepStatus: true,
			atEnd: true,
		});
	});

	it("statusIn: its own status when already in the category, else the first of that category in its project", () => {
		const custom = [
			...makeStatuses("p1"),
			makeStatus({
				id: "p2-a",
				projectId: "p2",
				category: "started",
				position: "a2",
			}),
			makeStatus({
				id: "p2-b",
				projectId: "p2",
				category: "started",
				position: "a1",
			}),
		];
		const map = new Map(custom.map((x) => [x.id, x]));
		expect(
			statusIn(map, { statusId: "p1-s1", projectId: "p1" }, "started"),
		).toBe("p1-s2");
		expect(
			statusIn(map, { statusId: "p1-s3", projectId: "p1" }, "started"),
		).toBe("p1-s3");
		expect(
			statusIn(map, { statusId: "p2-x", projectId: "p2" }, "started"),
		).toBe("p2-b");
		expect(
			statusIn(map, { statusId: "p2-x", projectId: "p2" }, "done"),
		).toBeUndefined();
	});
});
