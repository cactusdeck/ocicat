import type { FilterCondition } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { seedCycle, seedProject, seedTask } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { countTasks, searchTasks } from "./taskSearch";

const TODAY = "2026-11-16";

async function world() {
	const s = await setupTasks();
	const actor = as(s.ana.id);
	const past = await seedCycle(s.ctx, {
		projectId: s.project.id,
		startDate: "2026-11-02",
		endDate: "2026-11-15",
		closedAt: 5,
	});
	const current = await seedCycle(s.ctx, {
		projectId: s.project.id,
		startDate: "2026-11-16",
		endDate: "2026-11-29",
	});
	const next = await seedCycle(s.ctx, {
		projectId: s.project.id,
		startDate: "2026-11-30",
		endDate: "2026-12-13",
	});
	const todo = s.status("Por hacer").id;
	const mk = (title: string, cycleId: string | null) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: todo,
			title,
			cycleId,
		});
	await mk("old", past.id);
	await mk("now1", current.id);
	await mk("now2", current.id);
	await mk("soon", next.id);
	await mk("free", null);
	const search = (
		conditions: FilterCondition[],
		over: Record<string, unknown> = {},
	) =>
		searchTasks(s.ctx, actor, {
			workspaceId: s.ws.id,
			filter: { conditions },
			sort: { field: "number", dir: "asc" },
			today: TODAY,
			limit: 50,
			...over,
		});
	const titles = async (
		conditions: FilterCondition[],
		over: Record<string, unknown> = {},
	) => (await search(conditions, over)).items.map((i) => i.title);
	return { ...s, actor, past, current, next, search, titles };
}

const is = (values: string[], op: "is" | "is_not" = "is"): FilterCondition => ({
	field: "cycle",
	op,
	values,
});

describe("filter by cycle", () => {
	it("is current: the active cycle of each project, by the caller's today", async () => {
		const w = await world();
		expect(await w.titles([is(["current"])])).toEqual(["now1", "now2"]);
		expect(await w.titles([is(["current"])], { today: "2026-11-30" })).toEqual([
			"soon",
		]);
		// The last day of a cycle still counts, the day after does not.
		expect(await w.titles([is(["current"])], { today: "2026-11-29" })).toEqual([
			"now1",
			"now2",
		]);
		expect(await w.titles([is(["current"])], { today: "2026-12-14" })).toEqual(
			[],
		);
	});

	it("never counts a closed cycle as current", async () => {
		const w = await world();
		expect(await w.titles([is(["current"])], { today: "2026-11-10" })).toEqual(
			[],
		);
	});

	it("is none: tasks without a cycle", async () => {
		const w = await world();
		expect(await w.titles([is(["none"])])).toEqual(["free"]);
	});

	it("is backlog: no cycle, or a cycle that ended or was closed", async () => {
		const w = await world();
		// The past cycle is closed; the current and next are open.
		expect(await w.titles([is(["backlog"])])).toEqual(["old", "free"]);
		// A cycle whose last day has passed counts as ended even if not closed yet.
		expect(await w.titles([is(["backlog"])], { today: "2026-11-30" })).toEqual([
			"old",
			"now1",
			"now2",
			"free",
		]);
		// The last day of a cycle is still in the cycle.
		expect(await w.titles([is(["backlog"])], { today: "2026-11-29" })).toEqual([
			"old",
			"free",
		]);
		expect(await w.titles([is(["backlog", w.next.id])])).toEqual([
			"old",
			"soon",
			"free",
		]);
	});

	it("is_not backlog keeps only the tasks in an open, unfinished cycle", async () => {
		const w = await world();
		expect(await w.titles([is(["backlog"], "is_not")])).toEqual([
			"now1",
			"now2",
			"soon",
		]);
	});

	it("is a cycle id, or several", async () => {
		const w = await world();
		expect(await w.titles([is([w.next.id])])).toEqual(["soon"]);
		expect(await w.titles([is([w.past.id, w.next.id])])).toEqual([
			"old",
			"soon",
		]);
		expect(await w.titles([is([w.next.id, "none"])])).toEqual(["soon", "free"]);
	});

	it("is_not keeps the tasks without a cycle", async () => {
		const w = await world();
		expect(await w.titles([is([w.current.id], "is_not")])).toEqual([
			"old",
			"soon",
			"free",
		]);
		expect(await w.titles([is(["none"], "is_not")])).toEqual([
			"old",
			"now1",
			"now2",
			"soon",
		]);
		expect(await w.titles([is(["current"], "is_not")])).toEqual([
			"old",
			"soon",
			"free",
		]);
	});

	it("combines with other conditions", async () => {
		const w = await world();
		const hecho = w.status("Hecho").id;
		await seedTask(w.ctx, {
			projectId: w.project.id,
			statusId: hecho,
			title: "done now",
			cycleId: w.current.id,
		});
		const both = await w.titles([
			is(["current"]),
			{ field: "status", op: "is", values: [hecho] },
		]);
		expect(both).toEqual(["done now"]);
	});

	it("works across projects: each one's own current cycle", async () => {
		const w = await world();
		const other = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "OTR",
		});
		const oc = await seedCycle(w.ctx, {
			projectId: other.project.id,
			startDate: "2026-11-10",
			endDate: "2026-11-23",
		});
		await seedTask(w.ctx, {
			projectId: other.project.id,
			statusId: other.statuses[0]?.id ?? "",
			title: "other now",
			cycleId: oc.id,
		});
		expect((await w.titles([is(["current"])])).sort()).toEqual([
			"now1",
			"now2",
			"other now",
		]);
	});

	it("an id of a cycle that does not exist matches nothing", async () => {
		const w = await world();
		expect(await w.titles([is(["nope"])])).toEqual([]);
	});
});

describe("group by cycle", () => {
	it("counts per cycle in start-date order, the group without a cycle last (null key)", async () => {
		const w = await world();
		const counts = await countTasks(w.ctx, w.actor, {
			workspaceId: w.ws.id,
			filter: { conditions: [] },
			today: TODAY,
			groupBy: "cycle",
		});
		expect(counts.groups).toEqual([
			{ key: w.past.id, count: 1 },
			{ key: w.current.id, count: 2 },
			{ key: w.next.id, count: 1 },
			{ key: null, count: 1 },
		]);
		expect(counts.total).toBe(5);
	});

	it("opens a group with `within`, null being the group without a cycle", async () => {
		const w = await world();
		expect(
			await w.titles([], { within: { field: "cycle", key: w.current.id } }),
		).toEqual(["now1", "now2"]);
		expect(
			await w.titles([], { within: { field: "cycle", key: null } }),
		).toEqual(["free"]);
	});

	it("still rejects an empty group for fields that cannot be empty", async () => {
		const w = await world();
		const err = await rejection(
			w.search([], { within: { field: "status", key: null } }),
		);
		expect(err?.code).toBe("validation");
	});
});
