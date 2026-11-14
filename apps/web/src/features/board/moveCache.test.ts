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
	makeStatuses,
	makeTask,
	makeWorkspace,
} from "../../testing/fixtures";
import {
	applyMove,
	hidesStatus,
	isManualOrder,
	rollbackMove,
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
