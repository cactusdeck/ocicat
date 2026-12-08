import { describe, expect, it } from "vitest";
import { ActivityQuery } from "./schemas/activity";
import { CreateCommentInput, ReactionEmoji } from "./schemas/comment";
import {
	CalendarDate,
	CreateTaskInput,
	formatTaskRef,
	ListTasksQuery,
	MoveTaskInput,
	parseTaskRef,
	UpdateTaskInput,
} from "./schemas/task";

describe("CalendarDate", () => {
	it("accepts real dates only", () => {
		expect(CalendarDate.safeParse("2026-02-28").success).toBe(true);
		expect(CalendarDate.safeParse("2026-02-30").success).toBe(false);
		expect(CalendarDate.safeParse("0050-01-01").success).toBe(true);
		expect(CalendarDate.safeParse("0050-02-30").success).toBe(false);
		expect(CalendarDate.safeParse("2026-2-3").success).toBe(false);
	});
});

describe("CreateTaskInput", () => {
	const base = { projectId: "p1", title: "Do something" };
	it("applies defaults", () => {
		expect(CreateTaskInput.parse(base)).toMatchObject({
			priority: "none",
			assigneeIds: [],
			labelIds: [],
			description: "",
		});
	});
	it("requires the primary assignee to be assigned", () => {
		const r = CreateTaskInput.safeParse({
			...base,
			assigneeIds: ["u1"],
			primaryAssigneeId: "u3",
		});
		expect(r.success).toBe(false);
		expect(r.error?.issues[0]?.path).toEqual(["primaryAssigneeId"]);
	});
	it("requires start <= due", () => {
		const r = CreateTaskInput.safeParse({
			...base,
			startDate: "2026-05-02",
			dueDate: "2026-05-01",
		});
		expect(r.success).toBe(false);
		expect(r.error?.issues[0]?.path).toEqual(["dueDate"]);
	});
	it("caps assignees", () => {
		const ids = Array.from({ length: 21 }, (_, i) => `u${i}`);
		expect(
			CreateTaskInput.safeParse({ ...base, assigneeIds: ids }).success,
		).toBe(false);
	});
});

describe("other task inputs", () => {
	it("update needs one field", () => {
		expect(UpdateTaskInput.safeParse({}).success).toBe(false);
		expect(UpdateTaskInput.safeParse({ title: "x" }).success).toBe(true);
	});
	it("move", () => {
		expect(MoveTaskInput.safeParse({ afterTaskId: null }).success).toBe(true);
		expect(MoveTaskInput.safeParse({}).success).toBe(false);
		expect(MoveTaskInput.safeParse({ atEnd: true }).success).toBe(true);
		expect(
			MoveTaskInput.safeParse({ atEnd: true, afterTaskId: null }).success,
		).toBe(true);
		expect(
			MoveTaskInput.safeParse({ atEnd: true, afterTaskId: "t1" }).success,
		).toBe(false);
		expect(MoveTaskInput.safeParse({ atEnd: false }).success).toBe(false);
		// Status only: the task keeps its place in the order.
		expect(MoveTaskInput.safeParse({ statusId: "s2" }).success).toBe(true);
		expect(
			MoveTaskInput.safeParse({ statusId: "s2", afterTaskId: null }).success,
		).toBe(true);
	});
	it("move keepStatus: a position of any status, never together with a status", () => {
		for (const ok of [
			{ keepStatus: true, afterTaskId: "t1" },
			{ keepStatus: true, afterTaskId: null },
			{ keepStatus: true, beforeTaskId: "t1" },
			{ keepStatus: true, atStart: true },
			{ keepStatus: true, atEnd: true },
		])
			expect(MoveTaskInput.safeParse(ok).success).toBe(true);
		for (const bad of [
			{ keepStatus: true },
			{ keepStatus: true, statusId: "s1", afterTaskId: "t1" },
			{ keepStatus: false, afterTaskId: "t1" },
		])
			expect(MoveTaskInput.safeParse(bad).success).toBe(false);
	});
	it("move accepts exactly one position: after, before, end or start", () => {
		expect(MoveTaskInput.safeParse({ beforeTaskId: "t1" }).success).toBe(true);
		expect(MoveTaskInput.safeParse({ atStart: true }).success).toBe(true);
		expect(
			MoveTaskInput.safeParse({ statusId: "s2", atStart: true }).success,
		).toBe(true);
		expect(MoveTaskInput.safeParse({ atStart: false }).success).toBe(false);
		for (const both of [
			{ beforeTaskId: "t1", afterTaskId: "t2" },
			{ beforeTaskId: "t1", atEnd: true },
			{ beforeTaskId: "t1", atStart: true },
			{ atStart: true, atEnd: true },
			{ atStart: true, afterTaskId: "t2" },
		])
			expect(MoveTaskInput.safeParse(both).success, JSON.stringify(both)).toBe(
				false,
			);
	});
	it("list query limit", () => {
		expect(
			ListTasksQuery.safeParse({ projectId: "p", limit: "1000" }).success,
		).toBe(false);
		expect(ListTasksQuery.parse({ projectId: "p" }).limit).toBe(100);
		expect(ListTasksQuery.parse({ projectId: "p", limit: "20" }).limit).toBe(
			20,
		);
	});
	it("activity query and reactions", () => {
		expect(ActivityQuery.parse({}).limit).toBe(50);
		expect(ActivityQuery.safeParse({ limit: "101" }).success).toBe(false);
		expect(ReactionEmoji.safeParse("+1").success).toBe(true);
		expect(ReactionEmoji.safeParse("smile").success).toBe(false);
	});
	it("comments", () => {
		expect(CreateCommentInput.safeParse({ body: "  " }).success).toBe(false);
	});
});

describe("task refs", () => {
	it("parses and formats", () => {
		expect(parseTaskRef("pul-12")).toEqual({ key: "PUL", number: 12 });
		expect(parseTaskRef("PUL12")).toBeNull();
		expect(formatTaskRef("PUL", 12)).toBe("PUL-12");
	});
});
