import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	cycles,
	projectMembers,
	projects,
	taskEvents,
	tasks,
} from "../db/schema";
import {
	seedCycle,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { loadCycleFor } from "./cycleAccess";
import {
	createCycle,
	cycleState,
	deleteCycle,
	getCycle,
	listCycles,
	updateCycle,
} from "./cycles";

const TODAY = "2026-11-16"; // a Monday
const opts = { today: TODAY };

async function setup() {
	const s = await setupTasks();
	const guest = await seedUser(s.ctx, { name: "Gus" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guest.id, createdAt: 1 });
	const stranger = await seedUser(s.ctx, { name: "Zoe" });
	return {
		...s,
		admin: as(s.ana.id),
		member: as(s.bob.id),
		guest: as(guest.id),
		stranger: as(stranger.id),
	};
}
type S = Awaited<ReturnType<typeof setup>>;

const ops = (s: S) =>
	s.ctx.published.flatMap((p) =>
		p.event.type === "project" ? [p.event.op] : [],
	);

describe("cycleState", () => {
	const c = { startDate: "2026-11-16", endDate: "2026-11-29", closedAt: null };
	it("derives the four states from today", () => {
		expect(cycleState(c, "2026-11-15")).toBe("upcoming");
		expect(cycleState(c, "2026-11-16")).toBe("active");
		expect(cycleState(c, "2026-11-22")).toBe("active");
		expect(cycleState(c, "2026-11-30")).toBe("ended");
		expect(cycleState({ ...c, closedAt: 5 }, "2026-11-30")).toBe("closed");
	});

	it("keeps a cycle that ends today active", () => {
		expect(cycleState(c, "2026-11-29")).toBe("active");
	});

	it("a closed cycle is closed whatever today is", () => {
		expect(cycleState({ ...c, closedAt: 5 }, "2026-11-01")).toBe("closed");
		expect(cycleState({ ...c, closedAt: 5 }, "2026-11-20")).toBe("closed");
	});
});

describe("createCycle", () => {
	it("creates a cycle with the dates given", async () => {
		const s = await setup();
		const c = await createCycle(
			s.ctx,
			s.member,
			s.project.id,
			{ name: "Sprint 1", startDate: "2026-11-16", endDate: "2026-11-29" },
			opts,
		);
		expect(c).toEqual({
			id: expect.any(String),
			projectId: s.project.id,
			number: 1,
			name: "Sprint 1",
			startDate: "2026-11-16",
			endDate: "2026-11-29",
			state: "active",
			closedAt: null,
			summary: null,
		});
		expect(ops(s)).toEqual(["cycles"]);
	});

	it("without dates the first cycle starts today and lasts cycleWeeks", async () => {
		const s = await setup();
		const c = await createCycle(s.ctx, s.member, s.project.id, {}, opts);
		expect([c.startDate, c.endDate]).toEqual(["2026-11-16", "2026-11-29"]);
		await s.ctx.db
			.update(projects)
			.set({ cycleWeeks: 3 })
			.where(eq(projects.id, s.project.id));
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const o = await createCycle(s.ctx, s.admin, other.project.id, {}, opts);
		expect([o.startDate, o.endDate]).toEqual(["2026-11-16", "2026-11-29"]);
	});

	it("without dates it chains after the last cycle, the day after its end", async () => {
		const s = await setup();
		await s.ctx.db
			.update(projects)
			.set({ cycleWeeks: 3 })
			.where(eq(projects.id, s.project.id));
		await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-11-16", endDate: "2026-11-29" },
			opts,
		);
		const next = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		expect([next.number, next.startDate, next.endDate]).toEqual([
			2,
			"2026-11-30",
			"2026-12-20",
		]);
		expect(next.state).toBe("upcoming");
	});

	it("with only the start date, the end follows cycleWeeks", async () => {
		const s = await setup();
		const c = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-12-07" },
			opts,
		);
		expect(c.endDate).toBe("2026-12-20");
	});

	it("numbers cycles per project, consecutively", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const a = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		const b = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		const o = await createCycle(s.ctx, s.admin, other.project.id, {}, opts);
		expect([a.number, b.number, o.number]).toEqual([1, 2, 1]);
	});

	it("turns a blank name into no name", async () => {
		const s = await setup();
		const c = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ name: "  " },
			opts,
		);
		expect(c.name).toBeNull();
	});

	it("allows a cycle that starts before the project existed", async () => {
		const s = await setup();
		const c = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2025-11-03", endDate: "2025-11-16" },
			opts,
		);
		expect(c.state).toBe("ended");
	});

	it("accepts exactly 12 weeks and rejects 13", async () => {
		const s = await setup();
		const ok = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-01-05", endDate: "2026-03-29" },
			opts,
		);
		expect(ok.id).toBeTruthy();
		const err = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ startDate: "2026-05-04", endDate: "2026-08-02" },
				opts,
			),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("endDate");
	});

	it("rejects an end before the start, naming endDate", async () => {
		const s = await setup();
		const err = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ startDate: "2026-11-20", endDate: "2026-11-19" },
				opts,
			),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("endDate");
	});

	it("accepts a one-day cycle", async () => {
		const s = await setup();
		const c = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-11-20", endDate: "2026-11-20" },
			opts,
		);
		expect(c.startDate).toBe(c.endDate);
	});

	it("rejects an end date without a start date", async () => {
		const s = await setup();
		const err = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ endDate: "2026-11-30" },
				opts,
			),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("startDate");
	});

	it("rejects dates that do not exist", async () => {
		const s = await setup();
		const err = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ startDate: "2026-02-30", endDate: "2026-03-10" },
				opts,
			),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("startDate");
	});

	it("rejects an overlap of a single day, but allows adjacent cycles", async () => {
		const s = await setup();
		await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-11-16", endDate: "2026-11-29" },
			opts,
		);
		const err = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ startDate: "2026-11-29", endDate: "2026-12-12" },
				opts,
			),
		);
		expect(err?.code).toBe("conflict");
		const before = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ startDate: "2026-11-02", endDate: "2026-11-16" },
				opts,
			),
		);
		expect(before?.code).toBe("conflict");
		const adjacent = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-11-30", endDate: "2026-12-13" },
			opts,
		);
		expect(adjacent.number).toBe(2);
	});

	it("also conflicts with a closed cycle", async () => {
		const s = await setup();
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
			closedAt: 10,
		});
		const err = await rejection(
			createCycle(
				s.ctx,
				s.admin,
				s.project.id,
				{ startDate: "2026-11-10", endDate: "2026-11-20" },
				opts,
			),
		);
		expect(err?.code).toBe("conflict");
	});

	it("lets cycles of different projects overlap", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const dates = { startDate: "2026-11-16", endDate: "2026-11-29" };
		await createCycle(s.ctx, s.admin, s.project.id, dates, opts);
		const c = await createCycle(s.ctx, s.admin, other.project.id, dates, opts);
		expect(c.number).toBe(1);
	});

	it("a guest is forbidden and a stranger gets not_found", async () => {
		const s = await setup();
		expect(
			(await rejection(createCycle(s.ctx, s.guest, s.project.id, {}, opts)))
				?.code,
		).toBe("forbidden");
		expect(
			(await rejection(createCycle(s.ctx, s.stranger, s.project.id, {}, opts)))
				?.code,
		).toBe("not_found");
		expect(await s.ctx.db.select().from(cycles)).toEqual([]);
		expect(ops(s)).toEqual([]);
	});

	it("rejects a project that does not exist", async () => {
		const s = await setup();
		expect(
			(await rejection(createCycle(s.ctx, s.admin, "nope", {}, opts)))?.code,
		).toBe("not_found");
	});
});

describe("updateCycle", () => {
	async function two(s: S) {
		const a = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-11-16", endDate: "2026-11-29" },
			opts,
		);
		const b = await createCycle(
			s.ctx,
			s.admin,
			s.project.id,
			{ startDate: "2026-12-07", endDate: "2026-12-20" },
			opts,
		);
		s.ctx.published.splice(0);
		return { a, b };
	}

	it("renames a cycle and clears its name", async () => {
		const s = await setup();
		const { a } = await two(s);
		const named = await updateCycle(
			s.ctx,
			s.member,
			a.id,
			{ name: "Focus" },
			opts,
		);
		expect(named.name).toBe("Focus");
		const cleared = await updateCycle(
			s.ctx,
			s.member,
			a.id,
			{ name: null },
			opts,
		);
		expect(cleared.name).toBeNull();
		expect(ops(s)).toEqual(["cycles", "cycles"]);
	});

	it("changes the dates, one at a time or both", async () => {
		const s = await setup();
		const { a } = await two(s);
		const end = await updateCycle(
			s.ctx,
			s.admin,
			a.id,
			{ endDate: "2026-12-01" },
			opts,
		);
		expect([end.startDate, end.endDate]).toEqual(["2026-11-16", "2026-12-01"]);
		const both = await updateCycle(
			s.ctx,
			s.admin,
			a.id,
			{ startDate: "2026-11-09", endDate: "2026-11-22" },
			opts,
		);
		expect([both.startDate, both.endDate]).toEqual([
			"2026-11-09",
			"2026-11-22",
		]);
	});

	it("validates the final dates, not just the ones sent", async () => {
		const s = await setup();
		const { a } = await two(s);
		const before = await rejection(
			updateCycle(s.ctx, s.admin, a.id, { endDate: "2026-11-10" }, opts),
		);
		expect(before?.code).toBe("validation");
		expect(before?.details?.field).toBe("endDate");
		const long = await rejection(
			updateCycle(s.ctx, s.admin, a.id, { startDate: "2026-05-04" }, opts),
		);
		expect(long?.code).toBe("validation");
		const bad = await rejection(
			updateCycle(s.ctx, s.admin, a.id, { endDate: "2026-02-30" }, opts),
		);
		expect(bad?.code).toBe("validation");
		expect(bad?.details?.field).toBe("endDate");
	});

	it("conflicts when the new dates touch another cycle, but not itself", async () => {
		const s = await setup();
		const { a } = await two(s);
		const err = await rejection(
			updateCycle(s.ctx, s.admin, a.id, { endDate: "2026-12-07" }, opts),
		);
		expect(err?.code).toBe("conflict");
		const same = await updateCycle(
			s.ctx,
			s.admin,
			a.id,
			{ startDate: "2026-11-16", endDate: "2026-12-06" },
			opts,
		);
		expect(same.endDate).toBe("2026-12-06");
	});

	it("will not change the dates of a closed cycle, but renames it", async () => {
		const s = await setup();
		const { a } = await two(s);
		await s.ctx.db
			.update(cycles)
			.set({ closedAt: 99 })
			.where(eq(cycles.id, a.id));
		const err = await rejection(
			updateCycle(s.ctx, s.admin, a.id, { endDate: "2026-11-25" }, opts),
		);
		expect(err?.code).toBe("conflict");
		const renamed = await updateCycle(
			s.ctx,
			s.admin,
			a.id,
			{ name: "Hecho" },
			opts,
		);
		expect([renamed.name, renamed.state]).toEqual(["Hecho", "closed"]);
	});

	it("rejects an empty change", async () => {
		const s = await setup();
		const { a } = await two(s);
		const err = await rejection(updateCycle(s.ctx, s.admin, a.id, {}, opts));
		expect(err?.code).toBe("validation");
	});

	it("a guest is forbidden and a stranger gets not_found", async () => {
		const s = await setup();
		const { a } = await two(s);
		expect(
			(await rejection(updateCycle(s.ctx, s.guest, a.id, { name: "x" }, opts)))
				?.code,
		).toBe("forbidden");
		expect(
			(
				await rejection(
					updateCycle(s.ctx, s.stranger, a.id, { name: "x" }, opts),
				)
			)?.code,
		).toBe("not_found");
		expect(
			(
				await rejection(
					updateCycle(s.ctx, s.admin, "nope", { name: "x" }, opts),
				)
			)?.code,
		).toBe("not_found");
		expect(ops(s)).toEqual([]);
	});
});

describe("deleteCycle", () => {
	it("deletes the cycle and leaves its tasks without one, with no task history", async () => {
		const s = await setup();
		const c = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		const t = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			cycleId: c.id,
		});
		s.ctx.published.splice(0);
		await deleteCycle(s.ctx, s.member, c.id);
		expect(await s.ctx.db.select().from(cycles)).toEqual([]);
		const [row] = await s.ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.cycleId).toBeNull();
		expect(await s.ctx.db.select().from(taskEvents)).toEqual([]);
		expect(ops(s)).toEqual(["cycles"]);
	});

	it("refuses a closed cycle", async () => {
		const s = await setup();
		const c = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
			closedAt: 5,
		});
		const err = await rejection(deleteCycle(s.ctx, s.admin, c.id));
		expect(err?.code).toBe("conflict");
		expect(await s.ctx.db.select().from(cycles)).toHaveLength(1);
	});

	it("a guest is forbidden and a stranger gets not_found", async () => {
		const s = await setup();
		const c = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		expect((await rejection(deleteCycle(s.ctx, s.guest, c.id)))?.code).toBe(
			"forbidden",
		);
		expect((await rejection(deleteCycle(s.ctx, s.stranger, c.id)))?.code).toBe(
			"not_found",
		);
		expect((await rejection(deleteCycle(s.ctx, s.admin, "nope")))?.code).toBe(
			"not_found",
		);
		expect(await s.ctx.db.select().from(cycles)).toHaveLength(1);
	});
});

describe("listCycles and getCycle", () => {
	it("lists by start date with the state for the caller's today", async () => {
		const s = await setup();
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-12-07",
			endDate: "2026-12-20",
		});
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
			closedAt: 5,
			summary: JSON.stringify({
				done: 3,
				canceled: 1,
				carried: 2,
				points: { done: 5, total: 8 },
			}),
		});
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		const open = await listCycles(s.ctx, s.guest, s.project.id, opts);
		expect(open.map((c) => [c.number, c.state])).toEqual([
			[3, "active"],
			[1, "upcoming"],
		]);
		const all = await listCycles(s.ctx, s.guest, s.project.id, {
			...opts,
			include: "all",
		});
		expect(all.map((c) => [c.number, c.state])).toEqual([
			[2, "closed"],
			[3, "active"],
			[1, "upcoming"],
		]);
		expect(all[0]?.summary).toEqual({
			done: 3,
			canceled: 1,
			carried: 2,
			points: { done: 5, total: 8 },
		});
		const later = await listCycles(s.ctx, s.admin, s.project.id, {
			today: "2026-12-30",
			include: "open",
		});
		expect(later.map((c) => c.state)).toEqual(["ended", "ended"]);
	});

	it("does not show a project to a stranger", async () => {
		const s = await setup();
		expect(
			(await rejection(listCycles(s.ctx, s.stranger, s.project.id, opts)))
				?.code,
		).toBe("not_found");
	});

	it("getCycle loads the cycle and checks its project once, not twice", async () => {
		const s = await setup();
		const c = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		let calls = 0;
		s.ctx.policies.push(async (_q, next) => {
			calls++;
			return next();
		});
		await loadCycleFor(s.ctx, s.admin, c.id, "project.read");
		const once = calls;
		calls = 0;
		await getCycle(s.ctx, s.admin, c.id, opts);
		expect(once).toBeGreaterThan(0);
		expect(calls).toBe(once);
	});

	it("getCycle returns the cycle with its progress", async () => {
		const s = await setup();
		const c = await createCycle(s.ctx, s.admin, s.project.id, {}, opts);
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Hecho").id,
			cycleId: c.id,
			estimate: 3,
		});
		const got = await getCycle(s.ctx, s.guest, c.id, opts);
		expect(got.id).toBe(c.id);
		expect(got.progress.tasks.done).toBe(1);
		expect(got.progress.points.done).toBe(3);
		expect(got.progress.percent).toBe(100);
		expect(
			(await rejection(getCycle(s.ctx, s.stranger, c.id, opts)))?.code,
		).toBe("not_found");
		expect(
			(await rejection(getCycle(s.ctx, s.admin, "nope", opts)))?.code,
		).toBe("not_found");
	});
});
