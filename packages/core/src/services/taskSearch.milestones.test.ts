import type { FilterCondition } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { projectMembers } from "../db/schema";
import {
	seedMembership,
	seedMilestone,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { countTasks, searchTasks } from "./taskSearch";

const TODAY = "2026-11-16";

async function world() {
	const s = await setupTasks();
	const actor = as(s.ana.id);
	const beta = await seedMilestone(s.ctx, {
		workspaceId: s.ws.id,
		name: "Beta",
		targetDate: "2026-12-01",
	});
	const ga = await seedMilestone(s.ctx, {
		workspaceId: s.ws.id,
		name: "GA",
		targetDate: "2026-11-20",
	});
	const todo = s.status("Por hacer").id;
	const mk = (title: string, milestoneId: string | null) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: todo,
			title,
			milestoneId,
		});
	await mk("b1", beta.id);
	await mk("b2", beta.id);
	await mk("g1", ga.id);
	await mk("free", null);
	const base = (over: Record<string, unknown> = {}) => ({
		workspaceId: s.ws.id,
		filter: { conditions: [] as FilterCondition[] },
		sort: { field: "number" as const, dir: "asc" as const },
		today: TODAY,
		limit: 50,
		...over,
	});
	const titles = async (
		conditions: FilterCondition[],
		over: Record<string, unknown> = {},
	) =>
		(
			await searchTasks(
				s.ctx,
				actor,
				base({ filter: { conditions }, ...over }) as never,
			)
		).items.map((i) => i.title);
	return { ...s, actor, beta, ga, base, titles };
}

const is = (values: string[], op: "is" | "is_not" = "is"): FilterCondition => ({
	field: "milestone",
	op,
	values,
});

describe("filter by milestone", () => {
	it("matches an id, several ids and none", async () => {
		const w = await world();
		expect(await w.titles([is([w.beta.id])])).toEqual(["b1", "b2"]);
		expect(await w.titles([is([w.beta.id, w.ga.id])])).toEqual([
			"b1",
			"b2",
			"g1",
		]);
		expect(await w.titles([is(["none"])])).toEqual(["free"]);
		expect(await w.titles([is(["none", w.ga.id])])).toEqual(["g1", "free"]);
	});

	it("is_not keeps the tasks without a milestone, and an unknown id matches nothing", async () => {
		const w = await world();
		expect(await w.titles([is([w.beta.id], "is_not")])).toEqual(["g1", "free"]);
		expect(await w.titles([is(["nope"])])).toEqual([]);
		expect(await w.titles([is(["none"], "is_not")])).toEqual([
			"b1",
			"b2",
			"g1",
		]);
	});

	it("groups by milestone, by target date, the group without one last, and drills into a group", async () => {
		const w = await world();
		const counts = await countTasks(w.ctx, w.actor, {
			workspaceId: w.ws.id,
			filter: { conditions: [] },
			groupBy: "milestone",
			today: TODAY,
		});
		expect(counts.groups).toEqual([
			{ key: w.ga.id, count: 1 },
			{ key: w.beta.id, count: 2 },
			{ key: null, count: 1 },
		]);
		expect(
			await w.titles([], { within: { field: "milestone", key: w.beta.id } }),
		).toEqual(["b1", "b2"]);
		expect(
			await w.titles([], { within: { field: "milestone", key: null } }),
		).toEqual(["free"]);
	});

	it("does not exist for a guest: validation in filter, group and within", async () => {
		const w = await world();
		const gu = await seedUser(w.ctx);
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: gu.id,
			role: "guest",
		});
		await w.ctx.db
			.insert(projectMembers)
			.values({ projectId: w.project.id, userId: gu.id, createdAt: 1 });
		const guest = as(gu.id);
		const attempts = [
			searchTasks(
				w.ctx,
				guest,
				w.base({ filter: { conditions: [is([w.beta.id])] } }) as never,
			),
			countTasks(w.ctx, guest, {
				workspaceId: w.ws.id,
				filter: { conditions: [] },
				groupBy: "milestone",
				today: TODAY,
			}),
			searchTasks(
				w.ctx,
				guest,
				w.base({ within: { field: "milestone", key: null } }) as never,
			),
		];
		// They started at once: each one's rejection is caught right away.
		for (const e of await Promise.all(attempts.map((a) => rejection(a))))
			expect(e?.code).toBe("validation");
		const page = await searchTasks(w.ctx, guest, w.base() as never);
		expect(page.items.map((i) => i.milestoneId)).toEqual([
			null,
			null,
			null,
			null,
		]);
	});
});
