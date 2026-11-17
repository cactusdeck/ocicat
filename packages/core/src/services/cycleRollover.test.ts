import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cycles, projects, taskEvents, tasks } from "../db/schema";
import {
	seedCycle,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { rollOverCycles } from "./cycleRollover";
import { closeCycle, createCycle } from "./cycles";

const TODAY = "2026-11-16"; // a Monday

async function setup(opts: { enabled?: boolean } = {}) {
	const s = await setupTasks();
	await s.ctx.db
		.update(projects)
		.set({ cyclesEnabled: opts.enabled ?? true, cycleWeeks: 2 })
		.where(eq(projects.id, s.project.id));
	return s;
}
type S = Awaited<ReturnType<typeof setup>>;

/** 3 open tasks (two categories), 1 done (3 points), 1 canceled, all in `cycleId`. */
async function fillCycle(s: S, cycleId: string) {
	const task = (status: string, extra: object = {}) =>
		seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status(status).id,
			cycleId,
			...extra,
		});
	const open = [
		await task("Por hacer"),
		await task("En curso", { estimate: 5 }),
		await task("En revisión", { estimate: 2 }),
	];
	const done = await task("Hecho", { estimate: 3 });
	const canceled = await task("Cancelado", { estimate: 8 });
	return { open, done, canceled };
}

const cycleOf = async (s: S, taskId: string) =>
	(
		await s.ctx.db
			.select({ cycleId: tasks.cycleId })
			.from(tasks)
			.where(eq(tasks.id, taskId))
	)[0]?.cycleId;

const eventsOf = (s: S, taskId: string) =>
	s.ctx.db
		.select()
		.from(taskEvents)
		.where(eq(taskEvents.taskId, taskId))
		.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id));

const allCycles = (s: S) =>
	s.ctx.db
		.select()
		.from(cycles)
		.where(eq(cycles.projectId, s.project.id))
		.orderBy(asc(cycles.startDate));

const cycleOps = (s: S) =>
	s.ctx.published.filter(
		(p) => p.event.type === "project" && p.event.op === "cycles",
	).length;

describe("rollOverCycles", () => {
	it("closes an ended cycle and carries only the open tasks to the next one", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const next = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		const { open, done, canceled } = await fillCycle(s, old.id);

		const result = await rollOverCycles(s.ctx, TODAY);

		expect(result).toEqual({ closed: 1, carried: 3, created: 0 });
		for (const t of open) expect(await cycleOf(s, t.id)).toBe(next.id);
		expect(await cycleOf(s, done.id)).toBe(old.id);
		expect(await cycleOf(s, canceled.id)).toBe(old.id);
		const [closed] = await s.ctx.db
			.select()
			.from(cycles)
			.where(eq(cycles.id, old.id));
		expect(closed?.closedAt).toBe(s.ctx.now());
		expect(JSON.parse(closed?.summary ?? "null")).toEqual({
			done: 1,
			canceled: 1,
			carried: 3,
			points: { done: 3, total: 10 },
		});
	});

	it("writes a cycle event with carried: true by the system for each carried task", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const next = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		const { open, done } = await fillCycle(s, old.id);
		await rollOverCycles(s.ctx, TODAY);
		for (const t of open) {
			const [event] = await eventsOf(s, t.id);
			expect(event).toMatchObject({
				kind: "cycle",
				via: "system",
				actorId: null,
				tokenId: null,
				clientName: null,
				agentSessionId: null,
			});
			expect(JSON.parse(event?.data ?? "{}")).toEqual({
				from: old.id,
				to: next.id,
				carried: true,
			});
		}
		expect(await eventsOf(s, done.id)).toEqual([]);
	});

	it("creates the next cycle, the day after the end, when there is none and cycles are on", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const { open } = await fillCycle(s, old.id);
		const result = await rollOverCycles(s.ctx, TODAY);
		expect(result).toEqual({ closed: 1, carried: 3, created: 1 });
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.number, r.startDate, r.endDate])).toEqual([
			[1, "2026-11-02", "2026-11-15"],
			[2, "2026-11-16", "2026-11-29"],
		]);
		for (const t of open) expect(await cycleOf(s, t.id)).toBe(rows[1]?.id);
	});

	it("leaves the tasks without a cycle when cycles are off", async () => {
		const s = await setup({ enabled: false });
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const { open } = await fillCycle(s, old.id);
		const result = await rollOverCycles(s.ctx, TODAY);
		expect(result).toEqual({ closed: 1, carried: 3, created: 0 });
		expect(await allCycles(s)).toHaveLength(1);
		for (const t of open) {
			expect(await cycleOf(s, t.id)).toBeNull();
			const [event] = await eventsOf(s, t.id);
			expect(JSON.parse(event?.data ?? "{}")).toEqual({
				from: old.id,
				to: null,
				carried: true,
			});
		}
	});

	it("does not touch a cycle that ends today, only from the next day", async () => {
		const s = await setup();
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		expect(await rollOverCycles(s.ctx, "2026-11-15")).toEqual({
			closed: 0,
			carried: 0,
			created: 0,
		});
		expect(await rollOverCycles(s.ctx, "2026-11-16")).toMatchObject({
			closed: 1,
		});
	});

	it("rolls several overdue cycles in order and never creates overlapping ones", async () => {
		const s = await setup();
		const first = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-10-05",
			endDate: "2026-10-18",
		});
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-10-19",
			endDate: "2026-11-01",
		});
		const { open } = await fillCycle(s, first.id);

		const result = await rollOverCycles(s.ctx, TODAY);

		// 1 and 2 existed and are closed; the gap (Nov 2-15) stays a gap; 3 holds today.
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.number, r.startDate, r.endDate])).toEqual([
			[1, "2026-10-05", "2026-10-18"],
			[2, "2026-10-19", "2026-11-01"],
			[3, "2026-11-16", "2026-11-29"],
		]);
		expect(result).toEqual({ closed: 2, carried: 6, created: 1 });
		expect(rows.map((r) => r.closedAt !== null)).toEqual([true, true, false]);
		for (const r of rows.slice(2)) expect(r.startDate >= TODAY).toBe(true);
		for (const t of open) {
			expect(await cycleOf(s, t.id)).toBe(rows[2]?.id);
			expect(await eventsOf(s, t.id)).toHaveLength(2);
		}
		for (let i = 1; i < rows.length; i++)
			expect((rows[i]?.startDate ?? "") > (rows[i - 1]?.endDate ?? "")).toBe(
				true,
			);
	});

	it("a created cycle never overlaps a later closed cycle", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-12-07",
			endDate: "2026-12-20",
			closedAt: 1,
		});
		await fillCycle(s, old.id);
		await rollOverCycles(s.ctx, TODAY);
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.startDate, r.endDate])).toEqual([
			["2026-11-02", "2026-11-15"],
			["2026-12-07", "2026-12-20"],
			["2026-12-21", "2027-01-03"],
		]);
	});

	it("manual close of an ended cycle creates the next one from today, not in the past", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-10-05",
			endDate: "2026-10-18",
		});
		await closeCycle(s.ctx, as(s.ana.id), old.id, { today: TODAY });
		const rows = await allCycles(s);
		expect(rows[1]?.startDate).toBe(TODAY);
	});

	it("does nothing on a second pass", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await fillCycle(s, old.id);
		await rollOverCycles(s.ctx, TODAY);
		const published = s.ctx.published.length;
		const events = (await s.ctx.db.select().from(taskEvents)).length;
		expect(await rollOverCycles(s.ctx, TODAY)).toEqual({
			closed: 0,
			carried: 0,
			created: 0,
		});
		expect(s.ctx.published).toHaveLength(published);
		expect(await s.ctx.db.select().from(taskEvents)).toHaveLength(events);
	});

	it("two passes at once close the cycle only once", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await fillCycle(s, old.id);
		const [a, b] = await Promise.all([
			rollOverCycles(s.ctx, TODAY),
			rollOverCycles(s.ctx, TODAY),
		]);
		expect(a.closed + b.closed).toBe(1);
		expect(a.carried + b.carried).toBe(3);
		expect(await allCycles(s)).toHaveLength(2);
	});

	it("announces one project/cycles event per closed cycle, not one per task", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await fillCycle(s, old.id);
		await rollOverCycles(s.ctx, TODAY);
		expect(cycleOps(s)).toBe(1);
		expect(s.ctx.published.filter((p) => p.event.type === "task")).toEqual([]);
		const event = s.ctx.published[0]?.event;
		expect(event).toMatchObject({
			type: "project",
			op: "cycles",
			projectId: s.project.id,
			actorId: null,
		});
	});

	it("rolls the cycles of every project, each on its own", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await seedCycle(s.ctx, {
			projectId: other.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const result = await rollOverCycles(s.ctx, TODAY);
		// OTR has cycles off by default: nothing created there.
		expect(result).toEqual({ closed: 2, carried: 0, created: 1 });
	});

	it("keeps tasks in the trash in their cycle and skips archived projects", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const trashed = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			cycleId: old.id,
			deletedAt: 5,
		});
		await rollOverCycles(s.ctx, TODAY);
		expect(await cycleOf(s, trashed.id)).toBe(old.id);

		const s2 = await setup();
		await seedCycle(s2.ctx, {
			projectId: s2.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		await s2.ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, s2.project.id));
		expect(await rollOverCycles(s2.ctx, TODAY)).toEqual({
			closed: 0,
			carried: 0,
			created: 0,
		});
	});
});

describe("closeCycle (by hand)", () => {
	it("closes an active cycle on its first day: it keeps that day and the next one starts tomorrow", async () => {
		const s = await setup();
		const current = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		const { open, done } = await fillCycle(s, current.id);
		const dto = await closeCycle(s.ctx, as(s.bob.id), current.id, {
			today: TODAY,
		});
		expect(dto).toMatchObject({
			id: current.id,
			state: "closed",
			startDate: "2026-11-16",
			endDate: "2026-11-16",
			summary: { done: 1, canceled: 1, carried: 3 },
		});
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.number, r.startDate, r.endDate])).toEqual([
			[1, "2026-11-16", "2026-11-16"],
			[2, "2026-11-17", "2026-11-30"],
		]);
		for (const t of open) {
			expect(await cycleOf(s, t.id)).toBe(rows[1]?.id);
			const [event] = await eventsOf(s, t.id);
			expect(event).toMatchObject({ via: "web", actorId: s.bob.id });
			expect(JSON.parse(event?.data ?? "{}")).toMatchObject({ carried: true });
		}
		expect(await cycleOf(s, done.id)).toBe(current.id);
		expect(cycleOps(s)).toBe(1);
	});

	it("closes an active cycle early: it ends yesterday and the next one starts today", async () => {
		const s = await setup();
		const current = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-09",
			endDate: "2026-11-22",
		});
		const { open } = await fillCycle(s, current.id);
		const dto = await closeCycle(s.ctx, as(s.ana.id), current.id, {
			today: TODAY,
		});
		// The real dates are kept, not the planned ones.
		expect(dto).toMatchObject({
			state: "closed",
			startDate: "2026-11-09",
			endDate: "2026-11-15",
			summary: { done: 1, canceled: 1, carried: 3 },
		});
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.number, r.startDate, r.endDate])).toEqual([
			[1, "2026-11-09", "2026-11-15"],
			[2, "2026-11-16", "2026-11-29"],
		]);
		// The carried tasks are in a cycle that is running today.
		for (const t of open) expect(await cycleOf(s, t.id)).toBe(rows[1]?.id);
		// Nothing blocks a cycle from today anymore: the closed one no longer holds those days.
		await s.ctx.db.delete(cycles).where(eq(cycles.id, rows[1]?.id ?? ""));
		const fresh = await createCycle(
			s.ctx,
			as(s.ana.id),
			s.project.id,
			{ startDate: TODAY, endDate: "2026-11-22" },
			{ today: TODAY },
		);
		expect(fresh.state).toBe("active");
	});

	it("closes an upcoming cycle: it keeps only its first day and the next one follows", async () => {
		const s = await setup();
		const upcoming = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-23",
			endDate: "2026-12-06",
		});
		const { open } = await fillCycle(s, upcoming.id);
		const dto = await closeCycle(s.ctx, as(s.ana.id), upcoming.id, {
			today: TODAY,
		});
		expect(dto).toMatchObject({
			state: "closed",
			startDate: "2026-11-23",
			endDate: "2026-11-23",
		});
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.number, r.startDate, r.endDate])).toEqual([
			[1, "2026-11-23", "2026-11-23"],
			[2, "2026-11-24", "2026-12-07"],
		]);
		for (const t of open) expect(await cycleOf(s, t.id)).toBe(rows[1]?.id);
	});

	it("closing early hands the tasks to a later cycle that already exists", async () => {
		const s = await setup();
		const current = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-09",
			endDate: "2026-11-22",
		});
		const later = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-23",
			endDate: "2026-12-06",
		});
		const { open } = await fillCycle(s, current.id);
		await closeCycle(s.ctx, as(s.ana.id), current.id, { today: TODAY });
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.startDate, r.endDate])).toEqual([
			["2026-11-09", "2026-11-15"],
			["2026-11-23", "2026-12-06"],
		]);
		for (const t of open) expect(await cycleOf(s, t.id)).toBe(later.id);
	});

	it("closing an ended cycle by hand keeps its dates", async () => {
		const s = await setup();
		const old = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-02",
			endDate: "2026-11-15",
		});
		const dto = await closeCycle(s.ctx, as(s.ana.id), old.id, {
			today: TODAY,
		});
		expect([dto.startDate, dto.endDate]).toEqual(["2026-11-02", "2026-11-15"]);
		const rows = await allCycles(s);
		expect(rows.map((r) => [r.startDate, r.endDate])).toEqual([
			["2026-11-02", "2026-11-15"],
			["2026-11-16", "2026-11-29"],
		]);
	});

	it("rejects a cycle that is already closed and people who cannot see it", async () => {
		const s = await setup();
		const current = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
		});
		await closeCycle(s.ctx, as(s.ana.id), current.id, { today: TODAY });
		const again = await rejection(
			closeCycle(s.ctx, as(s.ana.id), current.id, { today: TODAY }),
		);
		expect(again?.code).toBe("conflict");
		const other = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2027-01-04",
			endDate: "2027-01-17",
		});
		const stranger = await seedUser(s.ctx, { name: "Zoe" });
		const err = await rejection(
			closeCycle(s.ctx, as(stranger.id), other.id, { today: TODAY }),
		);
		expect(err?.code).toBe("not_found");
	});
});

describe("createCycle start date", () => {
	it("starts today, not in the past, when the last cycle ended long ago", async () => {
		const s = await setup();
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-09-01",
			endDate: "2026-09-14",
		});
		const c = await createCycle(
			s.ctx,
			as(s.ana.id),
			s.project.id,
			{},
			{
				today: TODAY,
			},
		);
		expect([c.startDate, c.endDate]).toEqual(["2026-11-16", "2026-11-29"]);
	});
});
