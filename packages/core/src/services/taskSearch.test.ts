import type {
	CountTasksInput,
	FilterCondition,
	SearchTasksInput,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	projectMembers,
	taskAssignees,
	taskLabels,
	type tasks,
	tasks as tasksTable,
	workspaces,
} from "../db/schema";
import {
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import type { TestCtx } from "../testing/harness";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { updateInstanceAppearance } from "./appearance";
import { countTasks, searchTasks } from "./taskSearch";

const TODAY = "2026-11-13";

const cond = (
	field: FilterCondition["field"],
	values: string[],
	op: FilterCondition["op"] = "is",
): FilterCondition => ({ field, op, values });

function searcher(ctx: TestCtx, ws: string) {
	const search = (
		actor: Actor,
		over: Partial<SearchTasksInput> & {
			conditions?: FilterCondition[];
			q?: string;
		} = {},
	) => {
		const { conditions = [], q, ...rest } = over;
		return searchTasks(ctx, actor, {
			workspaceId: ws,
			filter: { conditions, ...(q ? { q } : {}) },
			sort: { field: "number", dir: "asc" },
			today: TODAY,
			limit: 50,
			...rest,
		});
	};
	const count = (
		actor: Actor,
		over: Partial<CountTasksInput> & {
			conditions?: FilterCondition[];
		} & Pick<CountTasksInput, "groupBy">,
	) => {
		const { conditions = [], ...rest } = over;
		return countTasks(ctx, actor, {
			workspaceId: ws,
			filter: { conditions },
			today: TODAY,
			...rest,
		});
	};
	return { search, count };
}

const titles = (r: { items: { title: string }[] }) =>
	r.items.map((i) => i.title);

async function assign(ctx: TestCtx, taskId: string, ...userIds: string[]) {
	await ctx.db
		.insert(taskAssignees)
		.values(userIds.map((userId) => ({ taskId, userId, createdAt: 1 })));
}
async function tag(ctx: TestCtx, taskId: string, ...labelIds: string[]) {
	await ctx.db
		.insert(taskLabels)
		.values(labelIds.map((labelId) => ({ taskId, labelId })));
}

async function world() {
	const s = await setupTasks();
	const { ctx, ws, project, status, ana, bob } = s;
	const todo = status("Por hacer").id;
	const doing = status("En curso").id;
	const done = status("Hecho").id;
	const bug = await seedLabel(ctx, { workspaceId: ws.id, name: "bug" });
	const ux = await seedLabel(ctx, { workspaceId: ws.id, name: "ux" });
	const mk = (title: string, over: Partial<typeof tasks.$inferInsert> = {}) =>
		seedTask(ctx, {
			projectId: project.id,
			statusId: todo,
			title,
			...over,
		});
	return {
		...s,
		todo,
		doing,
		done,
		bug,
		ux,
		mk,
		...searcher(ctx, ws.id),
		ana,
		bob,
	};
}

describe("searchTasks: filter fields", () => {
	it("status, statusCategory, priority: is and is_not", async () => {
		const w = await world();
		await w.mk("a", { priority: "urgent" });
		await w.mk("b", { statusId: w.doing, priority: "high" });
		await w.mk("c", { statusId: w.done });
		const actor = as(w.ana.id);
		expect(
			titles(
				await w.search(actor, { conditions: [cond("status", [w.doing])] }),
			),
		).toEqual(["b"]);
		expect(
			titles(
				await w.search(actor, {
					conditions: [cond("status", [w.doing], "is_not")],
				}),
			),
		).toEqual(["a", "c"]);
		expect(
			titles(
				await w.search(actor, {
					conditions: [cond("statusCategory", ["done"])],
				}),
			),
		).toEqual(["c"]);
		expect(
			titles(
				await w.search(actor, {
					conditions: [cond("statusCategory", ["done"], "is_not")],
				}),
			),
		).toEqual(["a", "b"]);
		expect(
			titles(
				await w.search(actor, {
					conditions: [cond("priority", ["urgent", "high"])],
				}),
			),
		).toEqual(["a", "b"]);
		expect(
			titles(
				await w.search(actor, {
					conditions: [cond("priority", ["urgent"], "is_not")],
				}),
			),
		).toEqual(["b", "c"]);
	});

	it("assignee: ids, me, none, is_not", async () => {
		const w = await world();
		const a = await w.mk("a");
		const b = await w.mk("b");
		await w.mk("c");
		await assign(w.ctx, a.id, w.ana.id);
		await assign(w.ctx, b.id, w.bob.id, w.ana.id);
		const ana = as(w.ana.id);
		const bob = as(w.bob.id);
		expect(
			titles(await w.search(ana, { conditions: [cond("assignee", ["me"])] })),
		).toEqual(["a", "b"]);
		expect(
			titles(await w.search(bob, { conditions: [cond("assignee", ["me"])] })),
		).toEqual(["b"]);
		expect(
			titles(
				await w.search(ana, { conditions: [cond("assignee", [w.bob.id])] }),
			),
		).toEqual(["b"]);
		expect(
			titles(await w.search(ana, { conditions: [cond("assignee", ["none"])] })),
		).toEqual(["c"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("assignee", ["none", w.bob.id])],
				}),
			),
		).toEqual(["b", "c"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("assignee", [w.bob.id], "is_not")],
				}),
			),
		).toEqual(["a", "c"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("assignee", ["none"], "is_not")],
				}),
			),
		).toEqual(["a", "b"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("assignee", ["me"], "is_not")],
				}),
			),
		).toEqual(["c"]);
	});

	it("label: ids, none, is_not; project", async () => {
		const w = await world();
		const a = await w.mk("a");
		const b = await w.mk("b");
		await w.mk("c");
		await tag(w.ctx, a.id, w.bug.id);
		await tag(w.ctx, b.id, w.bug.id, w.ux.id);
		const other = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "OTH",
		});
		await seedTask(w.ctx, {
			projectId: other.project.id,
			statusId: other.statuses[0]?.id ?? "",
			title: "z",
		});
		const ana = as(w.ana.id);
		expect(
			titles(await w.search(ana, { conditions: [cond("label", [w.ux.id])] })),
		).toEqual(["b"]);
		expect(
			titles(await w.search(ana, { conditions: [cond("label", ["none"])] })),
		).toEqual(["z", "c"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("label", [w.bug.id], "is_not")],
				}),
			),
		).toEqual(["z", "c"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("label", ["none"], "is_not")],
				}),
			),
		).toEqual(["a", "b"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("project", [other.project.id])],
				}),
			),
		).toEqual(["z"]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("project", [other.project.id], "is_not")],
				}),
			),
		).toEqual(["a", "b", "c"]);
	});

	it("joins conditions with AND and values with OR", async () => {
		const w = await world();
		await w.mk("a", { priority: "high" });
		await w.mk("b", { priority: "high", statusId: w.doing });
		await w.mk("c", { priority: "low", statusId: w.doing });
		const r = await w.search(as(w.ana.id), {
			conditions: [
				cond("priority", ["high", "low"]),
				cond("status", [w.doing]),
			],
		});
		expect(titles(r)).toEqual(["b", "c"]);
	});

	it("finds by reference and by accent-insensitive text, escaping wildcards", async () => {
		const w = await world();
		await w.mk("Árbol de login");
		await w.mk("100% ready");
		await w.mk("something else");
		const ana = as(w.ana.id);
		expect(titles(await w.search(ana, { q: "PUL-3" }))).toEqual([
			"something else",
		]);
		expect(titles(await w.search(ana, { q: "arbol" }))).toEqual([
			"Árbol de login",
		]);
		expect(titles(await w.search(ana, { q: "%" }))).toEqual(["100% ready"]);
		expect(titles(await w.search(ana, { q: "ZZZ-1" }))).toEqual([]);
	});

	it("unknown status, assignee and label ids match nothing, without error", async () => {
		const w = await world();
		await w.mk("a");
		const ana = as(w.ana.id);
		for (const c of [
			cond("status", ["nope"]),
			cond("assignee", ["nope"]),
			cond("label", ["nope"]),
			cond("project", ["nope"]),
		]) {
			const r = await w.search(ana, { conditions: [c] });
			expect(r.total).toBe(0);
			expect(r.items).toEqual([]);
			expect(r.scopeTotal).toBe(1);
		}
	});

	it("never returns deleted tasks or tasks of archived projects in the workspace search", async () => {
		const w = await world();
		await w.mk("live");
		await w.mk("gone", { deletedAt: 5 });
		const arch = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "ARC",
			archivedAt: 1,
		});
		await seedTask(w.ctx, {
			projectId: arch.project.id,
			statusId: arch.statuses[0]?.id ?? "",
			title: "old",
		});
		const ana = as(w.ana.id);
		expect(titles(await w.search(ana))).toEqual(["live"]);
		expect(titles(await w.search(ana, { projectId: arch.project.id }))).toEqual(
			["old"],
		);
	});

	it("accepts the workspace by slug and rejects a project of another workspace", async () => {
		const w = await world();
		await w.mk("a");
		const slug = w.ws.slug;
		const bySlug = await searchTasks(w.ctx, as(w.ana.id), {
			workspaceId: slug,
			filter: { conditions: [] },
			sort: { field: "number", dir: "asc" },
			today: TODAY,
			limit: 50,
		});
		expect(bySlug.total).toBe(1);
		const e = await rejection(
			w.search(as(w.ana.id), {
				workspaceId: "other-ws",
				projectId: w.project.id,
			}),
		);
		expect(e?.code).toBe("not_found");
	});
});

describe("searchTasks: type and epic", () => {
	async function typed() {
		const w = await world();
		const epic = await w.mk("epic", { type: "epic" });
		const other = await w.mk("other epic", { type: "epic" });
		await w.mk("plain");
		await w.mk("bug", { type: "bug" });
		await w.mk("in epic", { epicId: epic.id });
		await w.mk("in other", { type: "story", epicId: other.id });
		return { w, epic, other, ana: as(w.ana.id) };
	}

	it("type: is bug, is_not epic keeps the plain tasks", async () => {
		const { w, ana } = await typed();
		expect(
			titles(await w.search(ana, { conditions: [cond("type", ["bug"])] })),
		).toEqual(["bug"]);
		expect(
			titles(
				await w.search(ana, { conditions: [cond("type", ["epic"], "is_not")] }),
			),
		).toEqual(["plain", "bug", "in epic", "in other"]);
	});

	it("rejects a type outside the list and names the valid ones", async () => {
		const { w, ana } = await typed();
		const bad = await rejection(
			w.search(ana, { conditions: [cond("type", ["saga"])] }),
		);
		expect(bad?.code).toBe("validation");
		expect(bad?.message).toContain("task, story, bug, epic");
		expect(bad?.details?.valid).toEqual(["task", "story", "bug", "epic"]);
	});

	it("epic: by id, none, and is_not", async () => {
		const { w, epic, ana } = await typed();
		expect(
			titles(await w.search(ana, { conditions: [cond("epic", [epic.id])] })),
		).toEqual(["in epic"]);
		expect(
			titles(await w.search(ana, { conditions: [cond("epic", ["none"])] })),
		).toEqual(["epic", "other epic", "plain", "bug"]);
		// is_not keeps the tasks that have no epic at all
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("epic", [epic.id], "is_not")],
				}),
			),
		).toEqual(["epic", "other epic", "plain", "bug", "in other"]);
		expect(
			titles(
				await w.search(ana, { conditions: [cond("epic", ["none"], "is_not")] }),
			),
		).toEqual(["in epic", "in other"]);
	});

	it("an epic in the trash counts as no epic", async () => {
		const { w, epic, ana } = await typed();
		await w.ctx.db
			.update(tasksTable)
			.set({ deletedAt: 5 })
			.where(eq(tasksTable.id, epic.id));
		const none = titles(
			await w.search(ana, { conditions: [cond("epic", ["none"])] }),
		);
		expect(none).toContain("in epic");
		// ...and its id finds nothing, as everywhere the epic shows as gone.
		expect(
			titles(await w.search(ana, { conditions: [cond("epic", [epic.id])] })),
		).toEqual([]);
		expect(
			titles(
				await w.search(ana, {
					conditions: [cond("epic", [epic.id], "is_not")],
				}),
			),
		).toContain("in epic");
	});

	it("epic: a sub-task without an epic of its own matches its parent's", async () => {
		const { w, epic, other, ana } = await typed();
		const parent = (
			await w.ctx.db
				.select()
				.from(tasksTable)
				.where(eq(tasksTable.title, "in epic"))
		)[0];
		await w.mk("child", { parentId: parent?.id ?? null });
		await w.mk("child with own", {
			parentId: parent?.id ?? null,
			epicId: other.id,
		});
		await w.mk("sub-epic", { type: "epic", parentId: parent?.id ?? null });
		const search = async (values: string[], op: "is" | "is_not" = "is") =>
			titles(await w.search(ana, { conditions: [cond("epic", values, op)] }));
		expect(await search([epic.id])).toEqual(["in epic", "child"]);
		expect(await search([other.id])).toEqual(["in other", "child with own"]);
		expect(await search(["none"])).toEqual([
			"epic",
			"other epic",
			"plain",
			"bug",
			"sub-epic",
		]);
		expect(await search([epic.id], "is_not")).toEqual([
			"epic",
			"other epic",
			"plain",
			"bug",
			"in other",
			"child with own",
			"sub-epic",
		]);
		// The parent's epic in the trash: the child has no epic either way.
		await w.ctx.db
			.update(tasksTable)
			.set({ deletedAt: 5 })
			.where(eq(tasksTable.id, epic.id));
		expect(await search([epic.id])).toEqual([]);
		expect(await search(["none"])).toContain("child");
	});

	it("groups and restricts by type", async () => {
		const { w, ana } = await typed();
		const counts = await w.count(ana, { groupBy: "type" });
		expect(
			Object.fromEntries(counts.groups.map((g) => [g.key, g.count])),
		).toEqual({
			task: 2,
			bug: 1,
			epic: 2,
			story: 1,
		});
		expect(
			titles(await w.search(ana, { within: { field: "type", key: "bug" } })),
		).toEqual(["bug"]);
	});
});

describe("searchTasks: due", () => {
	it("splits the six ranges with today = 2026-11-13 and keeps done tasks out of overdue", async () => {
		const w = await world();
		await w.mk("overdue", { dueDate: "2026-11-12" });
		await w.mk("overdue-done", {
			dueDate: "2026-11-01",
			completedAt: 5,
			statusId: w.done,
		});
		await w.mk("today", { dueDate: "2026-11-13" });
		await w.mk("this-week", { dueDate: "2026-11-15" });
		await w.mk("next-week", { dueDate: "2026-11-16" });
		await w.mk("next-week-end", { dueDate: "2026-11-22" });
		await w.mk("later", { dueDate: "2026-11-23" });
		await w.mk("none");
		const ana = as(w.ana.id);
		const by = async (v: string, op: FilterCondition["op"] = "is") =>
			titles(await w.search(ana, { conditions: [cond("due", [v], op)] }));
		expect(await by("overdue")).toEqual(["overdue"]);
		expect(await by("today")).toEqual(["today"]);
		expect(await by("this_week")).toEqual(["this-week"]);
		expect(await by("next_week")).toEqual(["next-week", "next-week-end"]);
		expect(await by("later")).toEqual(["later"]);
		expect(await by("none")).toEqual(["none"]);
		expect(await by("overdue", "is_not")).toEqual([
			"overdue-done",
			"today",
			"this-week",
			"next-week",
			"next-week-end",
			"later",
			"none",
		]);
		expect(await by("none", "is_not")).toHaveLength(7);
	});
});

describe("searchTasks: due with the installation's first day of the week", () => {
	it("this_week and next_week follow a week that starts on Sunday (today is Friday 2026-11-13)", async () => {
		const w = await world();
		await w.mk("sat", { dueDate: "2026-11-14" });
		await w.mk("sun", { dueDate: "2026-11-15" });
		await w.mk("next-sat", { dueDate: "2026-11-21" });
		await w.mk("next-sun", { dueDate: "2026-11-22" });
		const ana = as(w.ana.id);
		const by = async (v: string) =>
			titles(await w.search(ana, { conditions: [cond("due", [v])] }));
		// Monday (default): the week ends Sunday the 15th.
		expect(await by("this_week")).toEqual(["sat", "sun"]);
		expect(await by("next_week")).toEqual(["next-sat", "next-sun"]);

		await updateInstanceAppearance(w.ctx, ana, { weekStartsOn: 0 });
		// Sunday: the week ends Saturday the 14th.
		expect(await by("this_week")).toEqual(["sat"]);
		expect(await by("next_week")).toEqual(["sun", "next-sat"]);
		expect(await by("later")).toEqual(["next-sun"]);
		const counted = await w.count(ana, {
			conditions: [cond("due", ["this_week"])],
			groupBy: "status",
		});
		expect(counted.total).toBe(1);
	});
});

describe("searchTasks: dueBefore", () => {
	it("keeps tasks due on or before that day and drops those with no due date (MCP search_issues)", async () => {
		const w = await world();
		await w.mk("early", { dueDate: "2026-01-10" });
		await w.mk("edge", { dueDate: "2026-03-01" });
		await w.mk("late", { dueDate: "2026-03-02" });
		await w.mk("none");
		const ana = as(w.ana.id);
		expect(titles(await w.search(ana, { dueBefore: "2026-03-01" }))).toEqual([
			"early",
			"edge",
		]);
		const both = await w.search(ana, {
			dueBefore: "2026-03-01",
			conditions: [cond("priority", ["none"])],
		});
		expect(both.total).toBe(2);
		expect(
			(await w.search(ana, { dueBefore: "2026-03-01", limit: 1 })).nextCursor,
		).not.toBeNull();
	});

	it("is a real calendar day", async () => {
		const w = await world();
		const bad = await rejection(
			w.search(as(w.ana.id), { dueBefore: "2026-02-30" }),
		);
		expect(bad?.code).toBe("validation");
	});

	it("dueAfter and dueBefore make a closed window that respects total and the cursor", async () => {
		const w = await world();
		await w.mk("feb28", { dueDate: "2026-02-28" });
		await w.mk("mar1", { dueDate: "2026-03-01" });
		await w.mk("mar15", { dueDate: "2026-03-15" });
		await w.mk("mar31", { dueDate: "2026-03-31" });
		await w.mk("apr1", { dueDate: "2026-04-01" });
		await w.mk("none");
		const ana = as(w.ana.id);
		const window = { dueAfter: "2026-03-01", dueBefore: "2026-03-31" };
		const all = await w.search(ana, window);
		expect(titles(all).sort()).toEqual(["mar1", "mar15", "mar31"]);
		expect(all.total).toBe(3);
		const first = await w.search(ana, { ...window, limit: 2 });
		expect(first.total).toBe(3);
		expect(first.nextCursor).not.toBeNull();
		const second = await w.search(ana, {
			...window,
			limit: 2,
			cursor: first.nextCursor ?? "",
		});
		expect(second.nextCursor).toBeNull();
		expect(titles(first).length + titles(second).length).toBe(3);
		expect(
			titles(await w.search(ana, { dueAfter: "2026-03-31" })).sort(),
		).toEqual(["apr1", "mar31"]);
	});

	it("dueAfter after dueBefore is a validation error on dueAfter", async () => {
		const w = await world();
		const bad = await rejection(
			w.search(as(w.ana.id), {
				dueAfter: "2026-04-01",
				dueBefore: "2026-03-01",
			}),
		);
		expect(bad?.code).toBe("validation");
		expect(bad?.details?.field).toBe("dueAfter");
		const same = await w.search(as(w.ana.id), {
			dueAfter: "2026-03-01",
			dueBefore: "2026-03-01",
		});
		expect(same.total).toBe(0);
	});
});

describe("searchTasks: within", () => {
	it("restricts to a group, on top of the filter", async () => {
		const w = await world();
		const a = await w.mk("a", { priority: "high" });
		const b = await w.mk("b", { statusId: w.done });
		await w.mk("c");
		await assign(w.ctx, a.id, w.ana.id);
		await tag(w.ctx, b.id, w.bug.id);
		const ana = as(w.ana.id);
		const within = (
			field: Exclude<
				NonNullable<SearchTasksInput["within"]>,
				unknown[]
			>["field"],
			key: string | null,
		) => w.search(ana, { within: { field, key } });
		expect(titles(await within("assignee", w.ana.id))).toEqual(["a"]);
		expect(titles(await within("assignee", null))).toEqual(["b", "c"]);
		expect(titles(await within("label", null))).toEqual(["a", "c"]);
		expect(titles(await within("label", w.bug.id))).toEqual(["b"]);
		expect(titles(await within("statusCategory", "done"))).toEqual(["b"]);
		expect(titles(await within("priority", "high"))).toEqual(["a"]);
		expect(titles(await within("project", w.project.id))).toHaveLength(3);
		expect(titles(await within("status", w.done))).toEqual(["b"]);
		// within is added even when the filter already has that field
		const both = await w.search(ana, {
			conditions: [cond("assignee", ["none"])],
			within: { field: "assignee", key: w.ana.id },
		});
		expect(both.total).toBe(0);
		// total includes within, scopeTotal never does
		const r = await within("assignee", w.ana.id);
		expect([r.total, r.scopeTotal]).toEqual([1, 3]);
	});
});

describe("searchTasks: Review Focus 1 (nothing leaks)", () => {
	async function secretWorld() {
		const w = await world();
		await w.mk("open one");
		const sec = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "SEC",
			visibility: "restricted",
			name: "Secret",
		});
		const secStatus = sec.statuses[0]?.id ?? "";
		const s1 = await seedTask(w.ctx, {
			projectId: sec.project.id,
			statusId: secStatus,
			title: "secret one",
		});
		await seedTask(w.ctx, {
			projectId: sec.project.id,
			statusId: secStatus,
			title: "secret two",
		});
		await assign(w.ctx, s1.id, w.ana.id);
		const lab = await seedLabel(w.ctx, {
			workspaceId: w.ws.id,
			name: "sec-label",
		});
		await tag(w.ctx, s1.id, lab.id);
		const guest = await seedUser(w.ctx, { name: "Gus" });
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: guest.id,
			role: "guest",
		});
		await w.ctx.db
			.insert(projectMembers)
			.values({ projectId: w.project.id, userId: guest.id, createdAt: 1 });
		const outsider = await seedUser(w.ctx, { name: "Out" });
		return { ...w, sec, secStatus, guest, outsider, lab };
	}

	it("a guest sees only the project they were given; scopeTotal does not count the rest", async () => {
		const w = await secretWorld();
		const r = await w.search(as(w.guest.id));
		expect(titles(r)).toEqual(["open one"]);
		expect([r.total, r.scopeTotal]).toEqual([1, 1]);
		const c = await w.count(as(w.guest.id), { groupBy: "project" });
		expect(c.groups).toEqual([{ key: w.project.id, count: 1 }]);
		expect(c.scopeTotal).toBe(1);
	});

	it("a restricted project id gives the same body as an invented id", async () => {
		const w = await secretWorld();
		const ask = (id: string) =>
			w.search(as(w.bob.id), { conditions: [cond("project", [id])] });
		expect(await ask(w.sec.project.id)).toEqual(await ask("invented-id"));
		expect((await ask(w.sec.project.id)).total).toBe(0);
		const cnt = (id: string) =>
			w.count(as(w.bob.id), {
				conditions: [cond("project", [id])],
				groupBy: "status",
			});
		expect(await cnt(w.sec.project.id)).toEqual(await cnt("invented-id"));
	});

	it("references, text and within of a hidden project find nothing, like an invented key", async () => {
		const w = await secretWorld();
		const bob = as(w.bob.id);
		expect(await w.search(bob, { q: "SEC-1" })).toEqual(
			await w.search(bob, { q: "NOP-1" }),
		);
		expect((await w.search(bob, { q: "secret" })).total).toBe(0);
		expect(
			await w.search(bob, {
				within: { field: "project", key: w.sec.project.id },
			}),
		).toEqual(
			await w.search(bob, { within: { field: "project", key: "invented" } }),
		);
		// a text that looks like a hidden key behaves like text, same as with an invented key
		await w.mk("sec-1 in a title");
		expect(titles(await w.search(bob, { q: "SEC-1" }))).toEqual(
			titles(await w.search(bob, { q: "NOP-1" })).concat(["sec-1 in a title"]),
		);
	});

	it("is_not over hidden ids equals is_not over an invented id and never shows hidden tasks", async () => {
		const w = await secretWorld();
		const bob = as(w.bob.id);
		const hiddenTask = await w.ctx.db.query.tasks.findFirst({
			where: (t, { eq }) => eq(t.projectId, w.sec.project.id),
		});
		const cases: [FilterCondition["field"], string][] = [
			["project", w.sec.project.id],
			["status", w.secStatus],
			["assignee", w.ana.id],
			["label", w.lab.id],
		];
		for (const [field, hidden] of cases) {
			const ask = (v: string) =>
				w.search(bob, { conditions: [cond(field, [v], "is_not")] });
			const real = await ask(hidden);
			expect(real).toEqual(await ask("invented-id"));
			expect(titles(real)).toEqual(["open one"]);
			expect(real.items.map((i) => i.id)).not.toContain(hiddenTask?.id);
			const counted = (v: string) =>
				w.count(bob, {
					conditions: [cond(field, [v], "is_not")],
					groupBy: "project",
				});
			expect(await counted(hidden)).toEqual(await counted("invented-id"));
		}
	});

	it("asking for a hidden project directly is not_found, as for an invented one", async () => {
		const w = await secretWorld();
		const a = await rejection(
			w.search(as(w.bob.id), { projectId: w.sec.project.id }),
		);
		const b = await rejection(
			w.search(as(w.bob.id), { projectId: "invented" }),
		);
		expect(a?.code).toBe("not_found");
		expect(a).toEqual(b);
		const c = await rejection(
			w.count(as(w.bob.id), { projectId: w.sec.project.id, groupBy: "status" }),
		);
		expect(c?.code).toBe("not_found");
	});

	it("someone outside the workspace gets not_found", async () => {
		const w = await secretWorld();
		const e = await rejection(w.search(as(w.outsider.id)));
		expect(e?.code).toBe("not_found");
		const e2 = await rejection(
			w.count(as(w.outsider.id), { groupBy: "project" }),
		);
		expect(e2?.code).toBe("not_found");
	});

	it("groups by assignee, project and label only show readable tasks", async () => {
		const w = await secretWorld();
		const bob = as(w.bob.id);
		expect((await w.count(bob, { groupBy: "assignee" })).groups).toEqual([
			{ key: null, count: 1 },
		]);
		expect((await w.count(bob, { groupBy: "project" })).groups).toEqual([
			{ key: w.project.id, count: 1 },
		]);
		expect((await w.count(bob, { groupBy: "label" })).groups).toEqual([
			{ key: null, count: 1 },
		]);
		expect((await w.count(bob, { groupBy: "assignee" })).total).toBe(1);
		const ana = await w.count(as(w.ana.id), { groupBy: "assignee" });
		expect(ana.groups).toEqual(
			[
				{ key: w.ana.id, count: 1 },
				{ key: null, count: 2 },
			].sort((a, b) => (a.key === null ? 1 : b.key === null ? -1 : 0)),
		);
	});

	it("ids from another workspace match nothing and give the body of an invented id", async () => {
		const w = await secretWorld();
		await w.ctx.db
			.insert(workspaces)
			.values({ id: "ws2", slug: "ws2", name: "Two", createdAt: 1 });
		const p2 = await seedProject(w.ctx, { workspaceId: "ws2", key: "TWO" });
		const foreignStatus = p2.statuses[0]?.id ?? "";
		const foreignTask = await seedTask(w.ctx, {
			projectId: p2.project.id,
			statusId: foreignStatus,
			title: "x",
		});
		const foreigner = await seedUser(w.ctx, { name: "Fran" });
		await assign(w.ctx, foreignTask.id, foreigner.id);
		const foreignLabel = await seedLabel(w.ctx, {
			workspaceId: "ws2",
			name: "f",
		});
		await tag(w.ctx, foreignTask.id, foreignLabel.id);
		const ana = as(w.ana.id);
		for (const field of ["status", "assignee", "label"] as const) {
			const real =
				field === "status"
					? foreignStatus
					: field === "assignee"
						? foreigner.id
						: foreignLabel.id;
			expect(
				await w.search(ana, { conditions: [cond(field, [real])] }),
			).toEqual(
				await w.search(ana, { conditions: [cond(field, ["invented"])] }),
			);
		}
		// the foreign task does not exist for ana in this workspace
		expect(titles(await w.search(ana))).not.toContain("x");
	});

	it("`me` is the caller: the same shared-style filter gives each person their own tasks", async () => {
		const w = await world();
		const a = await w.mk("ana's");
		const b = await w.mk("bob's");
		await assign(w.ctx, a.id, w.ana.id);
		await assign(w.ctx, b.id, w.bob.id);
		const conditions = [cond("assignee", ["me"])];
		expect(titles(await w.search(as(w.ana.id), { conditions }))).toEqual([
			"ana's",
		]);
		expect(titles(await w.search(as(w.bob.id), { conditions }))).toEqual([
			"bob's",
		]);
	});
});

describe("searchTasks: order and pages", () => {
	it("orders by every field in both directions, with empty values last", async () => {
		const w = await world();
		const rows = [
			{ t: "b", p: "low", d: "2026-11-20", c: 30, u: 10 },
			{ t: "A", p: "urgent", d: null, c: 10, u: 30 },
			{ t: "d", p: "none", d: "2026-11-01", c: 20, u: 20 },
			{ t: "c", p: "high", d: "2026-11-10", c: 40, u: 40 },
			{ t: "e", p: "medium", d: "2026-11-30", c: 50, u: 50 },
		];
		for (const r of rows)
			await w.mk(r.t, {
				priority: r.p,
				dueDate: r.d,
				createdAt: r.c,
				updatedAt: r.u,
			});
		const ana = as(w.ana.id);
		const order = async (
			field: SearchTasksInput["sort"]["field"],
			dir: "asc" | "desc",
		) => titles(await w.search(ana, { sort: { field, dir } }));
		expect(await order("number", "asc")).toEqual(["b", "A", "d", "c", "e"]);
		expect(await order("number", "desc")).toEqual(["e", "c", "d", "A", "b"]);
		expect(await order("rank", "asc")).toEqual(["b", "A", "d", "c", "e"]);
		expect(await order("rank", "desc")).toEqual(["e", "c", "d", "A", "b"]);
		expect(await order("priority", "asc")).toEqual(["A", "c", "e", "b", "d"]);
		expect(await order("priority", "desc")).toEqual(["d", "b", "e", "c", "A"]);
		expect(await order("dueDate", "asc")).toEqual(["d", "c", "b", "e", "A"]);
		expect(await order("dueDate", "desc")).toEqual(["e", "b", "c", "d", "A"]);
		expect(await order("createdAt", "asc")).toEqual(["A", "d", "b", "c", "e"]);
		expect(await order("createdAt", "desc")).toEqual(["e", "c", "b", "d", "A"]);
		expect(await order("updatedAt", "asc")).toEqual(["b", "d", "A", "c", "e"]);
		expect(await order("updatedAt", "desc")).toEqual(["e", "c", "A", "d", "b"]);
		expect(await order("title", "asc")).toEqual(["A", "b", "c", "d", "e"]);
		expect(await order("title", "desc")).toEqual(["e", "d", "c", "b", "A"]);
	});

	it("pages two by two without repeating or skipping, also with ties and empty values", async () => {
		const w = await world();
		const due = [
			"2026-11-02",
			null,
			"2026-11-02",
			null,
			"2026-11-05",
			"2026-11-02",
			null,
		];
		const pri = ["high", "high", "low", "low", "high", "urgent", "none"];
		for (let i = 0; i < due.length; i++)
			await w.mk(`t${i}`, {
				dueDate: due[i] ?? null,
				priority: pri[i] ?? "none",
				updatedAt: 100 + (i % 3),
			});
		const ana = as(w.ana.id);
		for (const field of [
			"dueDate",
			"priority",
			"updatedAt",
			"title",
			"number",
			"rank",
			"createdAt",
		] as const)
			for (const dir of ["asc", "desc"] as const) {
				const sort = { field, dir };
				const all = titles(await w.search(ana, { sort, limit: 50 }));
				const seen: string[] = [];
				let cursor: string | undefined;
				for (let guard = 0; guard < 10; guard++) {
					const page = await w.search(ana, {
						sort,
						limit: 2,
						...(cursor ? { cursor } : {}),
					});
					expect(page.total).toBe(7);
					expect(page.items.length).toBeLessThanOrEqual(2);
					seen.push(...titles(page));
					if (page.nextCursor === null) break;
					cursor = page.nextCursor;
				}
				expect(seen, `${field} ${dir}`).toEqual(all);
				expect(new Set(seen).size).toBe(7);
			}
	});

	it("rejects a cursor from another order, or a broken one, as validation on cursor", async () => {
		const w = await world();
		for (let i = 0; i < 3; i++) await w.mk(`t${i}`);
		const ana = as(w.ana.id);
		const page = await w.search(ana, {
			sort: { field: "number", dir: "asc" },
			limit: 1,
		});
		const cursor = page.nextCursor ?? "";
		for (const over of [
			{ sort: { field: "number" as const, dir: "desc" as const } },
			{ sort: { field: "title" as const, dir: "asc" as const } },
		]) {
			const e = await rejection(w.search(ana, { ...over, cursor }));
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("cursor");
		}
		for (const bad of ["@@@", "e30", ""]) {
			const e = await rejection(w.search(ana, { cursor: bad }));
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("cursor");
		}
	});

	it("a task in several groups appears once in a search", async () => {
		const w = await world();
		const t = await w.mk("multi");
		await assign(w.ctx, t.id, w.ana.id, w.bob.id);
		await tag(w.ctx, t.id, w.bug.id, w.ux.id);
		const r = await w.search(as(w.ana.id), {
			conditions: [
				cond("assignee", [w.ana.id, w.bob.id]),
				cond("label", [w.bug.id, w.ux.id]),
			],
		});
		expect(r.items).toHaveLength(1);
		expect(r.total).toBe(1);
		expect(r.items[0]?.assigneeIds).toHaveLength(2);
	});

	it("builds summaries across projects", async () => {
		const w = await world();
		await w.mk("here");
		const o = await seedProject(w.ctx, { workspaceId: w.ws.id, key: "OTH" });
		await seedTask(w.ctx, {
			projectId: o.project.id,
			statusId: o.statuses[0]?.id ?? "",
			title: "there",
		});
		const r = await w.search(as(w.ana.id), {
			sort: { field: "title", dir: "asc" },
		});
		expect(r.items.map((i) => i.ref)).toEqual(["PUL-1", "OTH-1"]);
	});
});

describe("countTasks", () => {
	it("a task with three assignees counts in three groups and once in total", async () => {
		const w = await world();
		const extra = await seedUser(w.ctx, { name: "Eva" });
		await seedMembership(w.ctx, { workspaceId: w.ws.id, userId: extra.id });
		const t = await w.mk("t");
		await w.mk("free");
		await assign(w.ctx, t.id, w.ana.id, w.bob.id, extra.id);
		const r = await w.count(as(w.ana.id), { groupBy: "assignee" });
		expect(r.total).toBe(2);
		expect(r.scopeTotal).toBe(2);
		expect(r.groups).toHaveLength(4);
		expect(
			r.groups.filter((g) => g.key !== null && g.count === 1),
		).toHaveLength(3);
		expect(r.groups.at(-1)).toEqual({ key: null, count: 1 });
	});

	it("applies the filter to counts, keeps scopeTotal, and omits empty groups (except status in a project)", async () => {
		const w = await world();
		await w.mk("a", { priority: "high" });
		await w.mk("b", { priority: "high", statusId: w.doing });
		await w.mk("c", { priority: "low" });
		const ana = as(w.ana.id);
		const byPriority = await w.count(ana, { groupBy: "priority" });
		expect(byPriority.groups).toEqual([
			{ key: "high", count: 2 },
			{ key: "low", count: 1 },
		]);
		const filtered = await w.count(ana, {
			groupBy: "priority",
			conditions: [cond("status", [w.todo])],
		});
		expect([filtered.total, filtered.scopeTotal]).toEqual([2, 3]);
		expect(filtered.groups).toEqual([
			{ key: "high", count: 1 },
			{ key: "low", count: 1 },
		]);
		const byCategory = await w.count(ana, { groupBy: "statusCategory" });
		expect(byCategory.groups.map((g) => g.key)).toEqual([
			"started",
			"unstarted",
		]);
	});

	it("groupBy status with a project returns every status, empty ones too, in order", async () => {
		const w = await world();
		await w.mk("a");
		await w.mk("b", { statusId: w.done });
		const r = await w.count(as(w.ana.id), {
			groupBy: "status",
			projectId: w.project.id,
		});
		expect(r.groups).toHaveLength(5);
		expect(r.groups.map((g) => g.count)).toEqual(
			(
				await w.ctx.db.query.statuses.findMany({
					orderBy: (s, { asc }) => asc(s.position),
				})
			).map((s) => (s.id === w.todo ? 1 : s.id === w.done ? 1 : 0)),
		);
		const wide = await w.count(as(w.ana.id), { groupBy: "status" });
		expect(wide.groups.every((g) => g.count > 0)).toBe(true);
		expect(wide.groups).toHaveLength(2);
	});

	it("groups by label with the null group, and by project", async () => {
		const w = await world();
		const a = await w.mk("a");
		await w.mk("b");
		await tag(w.ctx, a.id, w.bug.id, w.ux.id);
		const r = await w.count(as(w.ana.id), { groupBy: "label" });
		expect(r.total).toBe(2);
		expect(r.groups).toEqual([
			...[w.bug.id, w.ux.id].sort().map((key) => ({ key, count: 1 })),
			{ key: null, count: 1 },
		]);
		const p = await w.count(as(w.ana.id), { groupBy: "project" });
		expect(p.groups).toEqual([{ key: w.project.id, count: 2 }]);
	});
});
