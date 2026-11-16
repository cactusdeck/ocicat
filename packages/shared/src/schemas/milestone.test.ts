import { describe, expect, it } from "vitest";
import { FILTER_FIELDS, GROUP_FIELDS } from "../filterFields";
import { TASK_EVENT_KINDS, UNDOABLE_EVENT_KINDS } from "./activity";
import { GroupField, SearchTasksInput } from "./filter";
import {
	CreateMilestoneInput,
	MAX_OPEN_MILESTONES,
	MilestoneDTO,
	UpdateMilestoneInput,
} from "./milestone";
import { LiveEvent } from "./realtime";
import { CreateTaskInput, UpdateTaskInput } from "./task";

describe("milestone schemas", () => {
	it("keeps the cap of the plan", () => {
		expect(MAX_OPEN_MILESTONES).toBe(200);
	});

	it("accepts a name of 1 to 80 characters, trimmed, and an optional date", () => {
		expect(CreateMilestoneInput.parse({ name: "  Beta  " }).name).toBe("Beta");
		expect(CreateMilestoneInput.safeParse({ name: "   " }).success).toBe(false);
		expect(
			CreateMilestoneInput.safeParse({ name: "x".repeat(81) }).success,
		).toBe(false);
		expect(
			CreateMilestoneInput.safeParse({ name: "x".repeat(80) }).success,
		).toBe(true);
		expect(
			CreateMilestoneInput.safeParse({ name: "A", targetDate: "2026-02-30" })
				.success,
		).toBe(false);
		expect(
			CreateMilestoneInput.safeParse({ name: "A", targetDate: null }).success,
		).toBe(true);
	});

	it("updates a name, a date, a description or the closed flag, never nothing", () => {
		expect(UpdateMilestoneInput.safeParse({}).success).toBe(false);
		expect(UpdateMilestoneInput.safeParse({ closed: true }).success).toBe(true);
		expect(UpdateMilestoneInput.safeParse({ targetDate: null }).success).toBe(
			true,
		);
		expect(UpdateMilestoneInput.safeParse({ name: "" }).success).toBe(false);
	});

	it("describes a milestone with its progress", () => {
		const zero = { unstarted: 0, started: 0, done: 0, canceled: 0 };
		expect(
			MilestoneDTO.safeParse({
				id: "m1",
				workspaceId: "w1",
				name: "Beta",
				description: "",
				targetDate: null,
				closedAt: null,
				progress: { tasks: zero, points: zero, percent: 0 },
			}).success,
		).toBe(true);
	});

	it("extends the task, filter, history and live schemas", () => {
		expect(
			CreateTaskInput.parse({ projectId: "p", title: "t", milestoneId: null }),
		).toMatchObject({ milestoneId: null });
		expect(UpdateTaskInput.safeParse({ milestoneId: "m1" }).success).toBe(true);
		expect(FILTER_FIELDS).toContain("milestone");
		expect(GROUP_FIELDS).toContain("milestone");
		expect(TASK_EVENT_KINDS).toContain("milestone");
		expect(UNDOABLE_EVENT_KINDS).toContain("milestone");
		expect(GroupField.options).toContain("milestone");
		expect(
			LiveEvent.safeParse({
				type: "milestones",
				workspaceId: "w",
				projectId: null,
				actorId: null,
				at: 1,
			}).success,
		).toBe(true);
	});

	it("lets the group without a milestone be asked for", () => {
		const base = {
			workspaceId: "w",
			filter: { conditions: [] },
			sort: { field: "rank", dir: "asc" },
			today: "2026-11-16",
		};
		expect(
			SearchTasksInput.safeParse({
				...base,
				within: { field: "milestone", key: null },
			}).success,
		).toBe(true);
	});
});
