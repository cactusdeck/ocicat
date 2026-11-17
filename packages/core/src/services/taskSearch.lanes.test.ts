import type {
	CountTasksInput,
	SearchTasksInput,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projectMembers, taskAssignees, type tasks } from "../db/schema";
import {
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { countTasks, searchTasks } from "./taskSearch";

const TODAY = "2026-11-16";

async function world() {
	const s = await setupTasks();
	const actor = as(s.ana.id);
	const cara = await seedUser(s.ctx, { name: "Cara" });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cara.id });
	const todo = s.status("Por hacer");
	const doing = s.status("En curso");
	const done = s.status("Hecho");
	let t = 1;
	const mk = async (
		title: string,
		over: Partial<typeof tasks.$inferInsert> = {},
		assignees: string[] = [],
	) => {
		const row = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: todo.id,
			title,
			...over,
		});
		// Assignment order = createdAt, then the id.
		for (const userId of assignees)
			await s.ctx.db
				.insert(taskAssignees)
				.values({ taskId: row.id, userId, createdAt: t++ });
		return row;
	};
	const counts = (over: Partial<CountTasksInput>) =>
		countTasks(s.ctx, actor, {
			workspaceId: s.ws.id,
			filter: { conditions: [] },
			today: TODAY,
			groupBy: "owner",
			...over,
		} as CountTasksInput);
	const search = async (within: SearchTasksInput["within"]) =>
		(
			await searchTasks(s.ctx, actor, {
				workspaceId: s.ws.id,
				filter: { conditions: [] },
				sort: { field: "number", dir: "asc" },
				today: TODAY,
				limit: 50,
				within,
			} as SearchTasksInput)
		).items.map((i) => i.title);
	return { ...s, actor, cara, todo, doing, done, mk, counts, search };
}

const asMap = (groups: { key: string | null; count: number }[]) =>
	Object.fromEntries(groups.map((g) => [g.key ?? "null", g.count]));

describe("the person lane (owner)", () => {
	it("is the primary assignee, else the first assigned by assignment order", async () => {
		const w = await world();
		// Three assigned, no primary: Bob was assigned first.
		await w.mk("three", {}, [w.bob.id, w.cara.id, w.ana.id]);
		// Primary wins over assignment order.
		await w.mk("primary", { primaryAssigneeId: w.ana.id }, [
			w.bob.id,
			w.ana.id,
		]);
		await w.mk("nobody");
		const g = await w.counts({ groupBy: "owner" });
		expect(asMap(g.groups)).toEqual({
			[w.bob.id]: 1,
			[w.ana.id]: 1,
			null: 1,
		});
		expect(g.groups.at(-1)?.key).toBeNull();
		expect(await w.search({ field: "owner", key: w.bob.id })).toEqual([
			"three",
		]);
		expect(await w.search({ field: "owner", key: w.ana.id })).toEqual([
			"primary",
		]);
		expect(await w.search({ field: "owner", key: null })).toEqual(["nobody"]);
	});

	it("counts each task once (the list's assignee group counts it once per person)", async () => {
		const w = await world();
		await w.mk("a", {}, [w.bob.id, w.cara.id]);
		await w.mk("b", {}, [w.cara.id]);
		const lane = await w.counts({ groupBy: "owner" });
		expect(lane.groups.reduce((n, g) => n + g.count, 0)).toBe(2);
		const list = await w.counts({ groupBy: "assignee" });
		expect(list.groups.reduce((n, g) => n + g.count, 0)).toBe(3);
	});

	it("is internal: not a list group and not a group the schema lists", async () => {
		const { GROUP_FIELDS } = await import("@cactusdeck/pulso-shared");
		expect(GROUP_FIELDS as readonly string[]).not.toContain("owner");
		expect(GROUP_FIELDS as readonly string[]).toContain("epic");
	});
});

describe("the epic group", () => {
	it("counts the own epic, the parent's epic and 'no epic' (null); a trashed epic is no epic", async () => {
		const w = await world();
		const e1 = await w.mk("e1", { type: "epic" });
		const e2 = await w.mk("e2", { type: "epic" });
		const gone = await w.mk("gone", { type: "epic", deletedAt: 5 });
		await w.mk("own", { epicId: e1.id });
		const parent = await w.mk("parent", { type: "story", epicId: e2.id });
		await w.mk("child", { type: "task", parentId: parent.id });
		await w.mk("orphaned", { epicId: gone.id });
		await w.mk("plain");
		const g = await w.counts({ groupBy: "epic" });
		// e1, e2 (the epics themselves have no epic), plain, orphaned.
		expect(asMap(g.groups)).toEqual({
			[e1.id]: 1,
			[e2.id]: 2,
			null: 4,
		});
		expect(g.groups.at(-1)?.key).toBeNull();
		expect(await w.search({ field: "epic", key: e2.id })).toEqual([
			"parent",
			"child",
		]);
		expect((await w.search({ field: "epic", key: null })).sort()).toEqual(
			["e1", "e2", "orphaned", "plain"].sort(),
		);
	});

	it("a sub-task whose parent is trashed has no epic of its own to inherit", async () => {
		const w = await world();
		const e1 = await w.mk("e1", { type: "epic" });
		const parent = await w.mk("parent", { epicId: e1.id, deletedAt: 5 });
		await w.mk("child", { parentId: parent.id });
		expect(await w.search({ field: "epic", key: null })).toEqual([
			"e1",
			"child",
		]);
	});

	it("an epic is never in the epic of its parent", async () => {
		const w = await world();
		const e1 = await w.mk("e1", { type: "epic" });
		const parent = await w.mk("parent", { epicId: e1.id });
		await w.mk("sub-epic", { type: "epic", parentId: parent.id });
		expect(await w.search({ field: "epic", key: e1.id })).toEqual(["parent"]);
	});
});

describe("two-level counts", () => {
	async function board() {
		const w = await world();
		const e1 = await w.mk("e1", { type: "epic" });
		await w.mk("a1", { statusId: w.todo.id }, [w.bob.id]);
		await w.mk("a2", { statusId: w.doing.id }, [w.bob.id]);
		await w.mk("a3", { statusId: w.doing.id, epicId: e1.id }, [
			w.bob.id,
			w.cara.id,
		]);
		await w.mk("b1", { statusId: w.done.id }, [w.cara.id]);
		await w.mk("n1", { statusId: w.todo.id });
		await w.mk("n2", { statusId: w.doing.id, epicId: e1.id });
		return w;
	}

	it("lane x status equals counting by hand", async () => {
		const w = await board();
		const r = await w.counts({ groupBy: "owner", thenBy: "status" });
		const by = (key: string | null) => r.groups.find((g) => g.key === key);
		const sub = (key: string | null) => asMap(by(key)?.sub ?? []);
		expect(by(w.bob.id)?.count).toBe(3);
		expect(sub(w.bob.id)).toEqual({ [w.todo.id]: 1, [w.doing.id]: 2 });
		expect(sub(w.cara.id)).toEqual({ [w.done.id]: 1 });
		// The epic itself (no assignee) and n1 are to do; n2 is doing.
		expect(sub(null)).toEqual({ [w.todo.id]: 2, [w.doing.id]: 1 });
		for (const g of r.groups)
			expect(g.sub?.reduce((n, x) => n + x.count, 0)).toBe(g.count);
	});

	it("lane x category equals counting by hand", async () => {
		const w = await board();
		const r = await w.counts({ groupBy: "owner", thenBy: "statusCategory" });
		const sub = (key: string | null) =>
			asMap(r.groups.find((g) => g.key === key)?.sub ?? []);
		expect(sub(w.bob.id)).toEqual({ unstarted: 1, started: 2 });
		expect(sub(w.cara.id)).toEqual({ done: 1 });
	});

	it("epic lane x status; the epic itself sits in 'no epic'", async () => {
		const w = await board();
		const r = await w.counts({ groupBy: "epic", thenBy: "status" });
		const sub = (key: string | null) =>
			asMap(r.groups.find((g) => g.key === key)?.sub ?? []);
		const e1 = (await w.search({ field: "epic", key: null })).length;
		expect(e1).toBeGreaterThan(0);
		const epicId = r.groups.find((g) => g.key !== null)?.key ?? "";
		expect(sub(epicId)).toEqual({ [w.doing.id]: 2 });
	});

	it("without thenBy the groups carry no sub", async () => {
		const w = await board();
		const r = await w.counts({ groupBy: "owner" });
		expect(r.groups.every((g) => g.sub === undefined)).toBe(true);
	});

	it("rejects thenBy equal to groupBy or 'none' as validation", async () => {
		const w = await board();
		for (const thenBy of ["owner", "none"])
			expect(
				(await rejection(w.counts({ groupBy: "owner", thenBy } as never)))
					?.code,
			).toBe("validation");
	});

	it("respects the filter and the project scope in both levels", async () => {
		const w = await board();
		const r = await w.counts({
			groupBy: "owner",
			thenBy: "status",
			filter: {
				conditions: [{ field: "status", op: "is", values: [w.doing.id] }],
			},
		});
		expect(r.total).toBe(3);
		expect(r.groups.reduce((n, g) => n + g.count, 0)).toBe(3);
		expect(r.scopeTotal).toBe(7);
	});
});

describe("within with two levels", () => {
	it("narrows by the lane and then by the column", async () => {
		const w = await world();
		await w.mk("x1", { statusId: w.todo.id }, [w.bob.id]);
		await w.mk("x2", { statusId: w.doing.id }, [w.bob.id]);
		await w.mk("x3", { statusId: w.doing.id }, [w.cara.id]);
		await w.mk("x4", { statusId: w.doing.id });
		expect(
			await w.search([
				{ field: "owner", key: w.bob.id },
				{ field: "status", key: w.doing.id },
			]),
		).toEqual(["x2"]);
		expect(
			await w.search([
				{ field: "owner", key: null },
				{ field: "statusCategory", key: "started" },
			]),
		).toEqual(["x4"]);
		expect(await w.search([{ field: "owner", key: w.bob.id }])).toEqual([
			"x1",
			"x2",
		]);
	});

	it("rejects an empty list, three levels and a null key on a non-nullable field", async () => {
		const w = await world();
		const bad = async (within: unknown) =>
			(await rejection(w.search(within as never)))?.code;
		expect(await bad([])).toBe("validation");
		expect(
			await bad([
				{ field: "owner", key: "a" },
				{ field: "status", key: "b" },
				{ field: "project", key: "c" },
			]),
		).toBe("validation");
		expect(
			await bad([
				{ field: "owner", key: null },
				{ field: "status", key: null },
			]),
		).toBe("validation");
	});

	it("the project lane works across projects and keeps hidden projects out", async () => {
		const w = await world();
		const { project: p2, statuses: st2 } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "TWO",
			visibility: "restricted",
		});
		await seedTask(w.ctx, {
			projectId: p2.id,
			statusId: st2[0]?.id ?? "",
			title: "hidden",
		});
		await w.mk("visible");
		await w.ctx.db
			.delete(projectMembers)
			.where(eq(projectMembers.projectId, p2.id));
		const bob = as(w.bob.id);
		const r = await countTasks(w.ctx, bob, {
			workspaceId: w.ws.id,
			filter: { conditions: [] },
			today: TODAY,
			groupBy: "project",
			thenBy: "statusCategory",
		} as CountTasksInput);
		expect(r.groups.map((g) => g.key)).toEqual([w.project.id]);
	});
});
