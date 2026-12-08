import { describe, expect, it } from "vitest";
import { FILTER_FIELDS, GROUP_FIELDS } from "../filterFields";
import { TASK_EVENT_KINDS, UNDOABLE_EVENT_KINDS } from "./activity";
import {
	CreateCycleInput,
	CYCLE_MAX_WEEKS,
	CYCLE_STATES,
	CYCLE_WEEKS_DEFAULT,
	CycleDTO,
	closedEndDate,
	nextCycleStart,
	ProgressDTO,
	UpdateCycleInput,
} from "./cycle";
import { GroupField, SearchTasksInput } from "./filter";
import { UpdateProjectInput } from "./project";
import { ProjectLiveOp } from "./realtime";
import { CreateTaskInput, UpdateTaskInput } from "./task";

describe("cycle schemas", () => {
	it("keeps the constants of the plan", () => {
		expect(CYCLE_MAX_WEEKS).toBe(12);
		expect(CYCLE_WEEKS_DEFAULT).toBe(2);
		expect(CYCLE_STATES).toEqual(["upcoming", "active", "ended", "closed"]);
	});

	it("accepts a cycle with or without dates and rejects impossible ones", () => {
		expect(CreateCycleInput.safeParse({}).success).toBe(true);
		expect(
			CreateCycleInput.safeParse({
				name: "Sprint 1",
				startDate: "2026-11-16",
				endDate: "2026-11-29",
			}).success,
		).toBe(true);
		expect(
			CreateCycleInput.safeParse({ startDate: "2026-02-30" }).success,
		).toBe(false);
		expect(UpdateCycleInput.safeParse({ name: null }).success).toBe(true);
		expect(CreateCycleInput.safeParse({ name: "x".repeat(61) }).success).toBe(
			false,
		);
	});

	it("turns a blank name into null", () => {
		expect(CreateCycleInput.parse({ name: "   " }).name).toBeNull();
		expect(CreateCycleInput.parse({ name: " Focus " }).name).toBe("Focus");
	});

	it("describes a cycle and its progress", () => {
		const cycle = {
			id: "c1",
			projectId: "p1",
			number: 1,
			name: null,
			startDate: "2026-11-16",
			endDate: "2026-11-29",
			state: "active",
			closedAt: null,
			summary: null,
		};
		expect(CycleDTO.safeParse(cycle).success).toBe(true);
		const zero = { unstarted: 0, started: 0, done: 0, canceled: 0 };
		expect(
			ProgressDTO.safeParse({ tasks: zero, points: zero, percent: 0 }).success,
		).toBe(true);
	});

	it("extends the task, project, filter, history and live schemas", () => {
		expect(
			CreateTaskInput.parse({ projectId: "p", title: "t", cycleId: null }),
		).toMatchObject({ cycleId: null });
		expect(UpdateTaskInput.safeParse({ cycleId: "c1" }).success).toBe(true);
		expect(UpdateProjectInput.safeParse({ cyclesEnabled: true }).success).toBe(
			true,
		);
		expect(UpdateProjectInput.safeParse({ cycleWeeks: 8 }).success).toBe(true);
		expect(UpdateProjectInput.safeParse({ cycleWeeks: 9 }).success).toBe(false);
		expect(UpdateProjectInput.safeParse({ cycleWeeks: 0 }).success).toBe(false);
		expect(FILTER_FIELDS).toContain("cycle");
		expect(GROUP_FIELDS).toContain("cycle");
		expect(TASK_EVENT_KINDS).toContain("cycle");
		expect(UNDOABLE_EVENT_KINDS).toContain("cycle");
		expect(ProjectLiveOp.options).toContain("cycles");
		expect(GroupField.options).toContain("cycle");
	});

	it("lets the group without a cycle be asked for", () => {
		const base = {
			workspaceId: "w",
			filter: { conditions: [] },
			sort: { field: "rank", dir: "asc" },
			today: "2026-11-16",
		};
		expect(
			SearchTasksInput.safeParse({
				...base,
				within: { field: "cycle", key: null },
			}).success,
		).toBe(true);
		expect(
			SearchTasksInput.safeParse({
				...base,
				within: { field: "status", key: null },
			}).success,
		).toBe(false);
	});
});

describe("closing a cycle on a given day", () => {
	const cycle = { startDate: "2026-11-09", endDate: "2026-11-22" };
	it("ends the day before when it closes early, never before its first day", () => {
		expect(closedEndDate(cycle, "2026-11-16")).toBe("2026-11-15");
		expect(closedEndDate(cycle, "2026-11-09")).toBe("2026-11-09");
		// Upcoming: only its first day stays.
		expect(closedEndDate(cycle, "2026-11-01")).toBe("2026-11-09");
		// On its last day it ends the day before, so the next one can start today.
		expect(closedEndDate(cycle, "2026-11-22")).toBe("2026-11-21");
	});
	it("keeps the planned end once it is over", () => {
		expect(closedEndDate(cycle, "2026-11-23")).toBe("2026-11-22");
		expect(closedEndDate(cycle, "2027-03-01")).toBe("2026-11-22");
	});
	it("starts the next cycle the day after the last end, never in the past", () => {
		expect(nextCycleStart("2026-11-15", "2026-11-16")).toBe("2026-11-16");
		expect(nextCycleStart("2026-11-16", "2026-11-16")).toBe("2026-11-17");
		expect(nextCycleStart("2026-10-01", "2026-11-16")).toBe("2026-11-16");
	});
});
