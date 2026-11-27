import { describe, expect, it } from "vitest";
import {
	DUE_BUCKETS,
	FILTER_FIELDS,
	GROUP_FIELDS,
	isBuiltInLayout,
	LANE_FIELDS,
	LAYOUTS,
	MAX_LANES,
	MAX_VIEWS_PER_SCOPE,
	PRIORITIES,
	SORT_FIELDS,
	STATUS_CATEGORIES,
} from "./filterFields";
import * as barrel from "./index";
import {
	CountTasksInput,
	EMPTY_FILTER,
	FilterCondition,
	SearchTasksDTO,
	SearchTasksInput,
	TaskCountsDTO,
	TaskFilter,
} from "./schemas/filter";
import {
	CreateViewInput,
	Layout,
	UpdateViewInput,
	ViewConfig,
	ViewDTO,
} from "./schemas/view";

const cond = (field: string, values: string[], op = "is") => ({
	field,
	op,
	values,
});

describe("FilterCondition values", () => {
	it("rejects an empty list and repeated values", () => {
		expect(FilterCondition.safeParse(cond("status", [])).success).toBe(false);
		expect(FilterCondition.safeParse(cond("status", ["a", "a"])).success).toBe(
			false,
		);
	});

	it("rejects more than 50 values", () => {
		const many = Array.from({ length: 51 }, (_, i) => `s${i}`);
		expect(FilterCondition.safeParse(cond("status", many)).success).toBe(false);
		expect(
			FilterCondition.safeParse(cond("status", many.slice(1))).success,
		).toBe(true);
	});

	it("checks closed lists per field", () => {
		expect(FilterCondition.safeParse(cond("priority", ["nope"])).success).toBe(
			false,
		);
		expect(FilterCondition.safeParse(cond("priority", ["high"])).success).toBe(
			true,
		);
		expect(
			FilterCondition.safeParse(cond("due", ["overdue", "none"])).success,
		).toBe(true);
		expect(FilterCondition.safeParse(cond("due", ["soon"])).success).toBe(
			false,
		);
		expect(
			FilterCondition.safeParse(cond("statusCategory", ["done"])).success,
		).toBe(true);
		expect(
			FilterCondition.safeParse(cond("statusCategory", ["open"])).success,
		).toBe(false);
	});

	it("accepts any id for status, project; keywords for assignee and label", () => {
		expect(FilterCondition.safeParse(cond("status", ["x1"])).success).toBe(
			true,
		);
		expect(FilterCondition.safeParse(cond("project", ["p1"])).success).toBe(
			true,
		);
		expect(
			FilterCondition.safeParse(
				cond("assignee", ["me", "none", "u1"], "is_not"),
			).success,
		).toBe(true);
		expect(FilterCondition.safeParse(cond("label", ["none"])).success).toBe(
			true,
		);
	});

	it("reports the offending value in the path", () => {
		const r = FilterCondition.safeParse(cond("priority", ["high", "nope"]));
		expect(r.success).toBe(false);
		expect(r.error?.issues[0]?.path).toEqual(["values", 1]);
	});

	it("rejects an unknown op or field", () => {
		expect(
			FilterCondition.safeParse(cond("status", ["a"], "like")).success,
		).toBe(false);
		expect(FilterCondition.safeParse(cond("color", ["a"])).success).toBe(false);
	});
});

describe("TaskFilter", () => {
	it("EMPTY_FILTER is valid", () => {
		expect(TaskFilter.safeParse(EMPTY_FILTER).success).toBe(true);
	});

	it("a repeated field fails on the second condition", () => {
		const r = TaskFilter.safeParse({
			conditions: [
				cond("status", ["a"]),
				cond("priority", ["high"]),
				cond("status", ["b"]),
			],
		});
		expect(r.success).toBe(false);
		expect(r.error?.issues[0]?.path).toEqual(["conditions", 2, "field"]);
	});

	it("allows at most 10 conditions", () => {
		const eleven = Array.from({ length: 11 }, () => cond("status", ["a"]));
		expect(TaskFilter.safeParse({ conditions: eleven }).success).toBe(false);
	});

	it("q is trimmed, 1..200", () => {
		expect(TaskFilter.parse({ conditions: [], q: "  hi " }).q).toBe("hi");
		expect(TaskFilter.safeParse({ conditions: [], q: "   " }).success).toBe(
			false,
		);
		expect(
			TaskFilter.safeParse({ conditions: [], q: "x".repeat(201) }).success,
		).toBe(false);
	});
});

describe("SearchTasksInput", () => {
	const base = {
		workspaceId: "w1",
		filter: EMPTY_FILTER,
		sort: { field: "rank", dir: "asc" },
		today: "2026-11-13",
	};

	it("defaults limit to 50 and bounds it to 1..200", () => {
		expect(SearchTasksInput.parse(base).limit).toBe(50);
		expect(SearchTasksInput.safeParse({ ...base, limit: 201 }).success).toBe(
			false,
		);
		expect(SearchTasksInput.safeParse({ ...base, limit: 0 }).success).toBe(
			false,
		);
	});

	it("requires a real calendar day for today", () => {
		expect(
			SearchTasksInput.safeParse({ ...base, today: "2026-02-30" }).success,
		).toBe(false);
	});

	it("within.key null is valid only for assignee and label", () => {
		for (const field of ["assignee", "label"]) {
			expect(
				SearchTasksInput.safeParse({ ...base, within: { field, key: null } })
					.success,
			).toBe(true);
		}
		for (const field of ["status", "statusCategory", "priority", "project"]) {
			const r = SearchTasksInput.safeParse({
				...base,
				within: { field, key: null },
			});
			expect(r.success, field).toBe(false);
			expect(r.error?.issues[0]?.path).toEqual(["within", "key"]);
			expect(
				SearchTasksInput.safeParse({ ...base, within: { field, key: "k" } })
					.success,
			).toBe(true);
		}
	});

	it("within.field cannot be none", () => {
		expect(
			SearchTasksInput.safeParse({
				...base,
				within: { field: "none", key: "k" },
			}).success,
		).toBe(false);
	});
});

describe("CountTasksInput and DTOs", () => {
	it("groupBy cannot be none", () => {
		const base = {
			workspaceId: "w1",
			filter: EMPTY_FILTER,
			today: "2026-11-13",
		};
		expect(
			CountTasksInput.safeParse({ ...base, groupBy: "status" }).success,
		).toBe(true);
		expect(
			CountTasksInput.safeParse({ ...base, groupBy: "none" }).success,
		).toBe(false);
	});

	it("counts allow a null group key", () => {
		expect(
			TaskCountsDTO.safeParse({
				total: 3,
				scopeTotal: 9,
				groups: [
					{ key: "a", count: 2 },
					{ key: null, count: 1 },
				],
			}).success,
		).toBe(true);
	});

	it("SearchTasksDTO extends the task page with scopeTotal", () => {
		expect(
			SearchTasksDTO.safeParse({
				items: [],
				total: 0,
				nextCursor: null,
				scopeTotal: 4,
			}).success,
		).toBe(true);
		expect(
			SearchTasksDTO.safeParse({ items: [], total: 0, nextCursor: null })
				.success,
		).toBe(false);
	});
});

describe("views", () => {
	const config = {
		layout: "board",
		filter: EMPTY_FILTER,
		sort: { field: "rank", dir: "asc" },
		groupBy: "assignee",
	};

	it("a board grouped by assignee is a valid config (the web decides)", () => {
		expect(ViewConfig.safeParse(config).success).toBe(true);
	});

	it("rejects unknown layout, sort field and group field", () => {
		expect(ViewConfig.safeParse({ ...config, layout: "gantt" }).success).toBe(
			false,
		);
		expect(
			ViewConfig.safeParse({ ...config, sort: { field: "x", dir: "asc" } })
				.success,
		).toBe(false);
		expect(ViewConfig.safeParse({ ...config, groupBy: "color" }).success).toBe(
			false,
		);
	});

	it("a view may use an extension's layout, `ext:<id>.<name>`; the built-in Layout stays the two", () => {
		// The id as any extension's (no hyphen, C10); the name may have one.
		for (const layout of ["ext:sample.table", "ext:myext.cards-2"])
			expect(ViewConfig.parse({ ...config, layout }).layout).toBe(layout);
		for (const layout of [
			"ext:",
			"ext:sample",
			"ext:sample.",
			"ext:.table",
			"ext:Sample.table",
			"ext:sample.Table",
			"ext:s.table",
			"ext:sample.t",
			"ext:sample.table.x",
			"ext:sample table",
			"ext:9sample.table",
			"ext:my-ext.cards",
			`ext:${"a".repeat(32)}.table`,
			"EXT:sample.table",
			" ext:sample.table",
		])
			expect(ViewConfig.safeParse({ ...config, layout }).success, layout).toBe(
				false,
			);
		expect(Layout.safeParse("ext:sample.table").success).toBe(false);
		expect(LAYOUTS).toEqual(["board", "list"]);
		expect(isBuiltInLayout("board")).toBe(true);
		expect(isBuiltInLayout("list")).toBe(true);
		expect(isBuiltInLayout("ext:sample.table")).toBe(false);
	});

	it("CreateViewInput trims the name (1..60) and allows a workspace-wide view", () => {
		const input = {
			workspaceId: "w1",
			projectId: null,
			name: "  Mine ",
			shared: false,
			config,
		};
		expect(CreateViewInput.parse(input).name).toBe("Mine");
		expect(CreateViewInput.safeParse({ ...input, name: "  " }).success).toBe(
			false,
		);
		expect(
			CreateViewInput.safeParse({ ...input, name: "x".repeat(61) }).success,
		).toBe(false);
	});

	it("UpdateViewInput takes any subset but not nothing", () => {
		expect(UpdateViewInput.safeParse({ shared: true }).success).toBe(true);
		expect(UpdateViewInput.safeParse({ name: "A", config }).success).toBe(true);
		expect(UpdateViewInput.safeParse({}).success).toBe(false);
	});

	it("ViewDTO carries broken, mine and canEdit", () => {
		const dto = {
			id: "v1",
			workspaceId: "w1",
			projectId: null,
			ownerId: null,
			name: "All",
			shared: true,
			config,
			mine: false,
			canEdit: false,
			broken: false,
			createdAt: 1,
			updatedAt: 2,
		};
		expect(ViewDTO.safeParse(dto).success).toBe(true);
		const { broken: _b, ...without } = dto;
		expect(ViewDTO.safeParse(without).success).toBe(false);
	});
});

describe("constants", () => {
	it("are exported verbatim and zod-free from the barrel", () => {
		expect(DUE_BUCKETS).toEqual([
			"overdue",
			"today",
			"this_week",
			"next_week",
			"later",
			"none",
		]);
		expect(FILTER_FIELDS).toEqual([
			"status",
			"statusCategory",
			"assignee",
			"label",
			"priority",
			"project",
			"due",
			"type",
			"epic",
			"cycle",
			"milestone",
		]);
		expect(SORT_FIELDS).toEqual([
			"rank",
			"priority",
			"dueDate",
			"createdAt",
			"updatedAt",
			"title",
			"number",
		]);
		expect(GROUP_FIELDS).toEqual([
			"status",
			"statusCategory",
			"assignee",
			"priority",
			"label",
			"project",
			"type",
			"epic",
			"cycle",
			"milestone",
			"none",
		]);
		expect(LANE_FIELDS).toEqual(["assignee", "epic", "project"]);
		expect(MAX_LANES).toBe(50);
		expect(LAYOUTS).toEqual(["board", "list"]);
		expect(MAX_VIEWS_PER_SCOPE).toBe(100);
		expect(barrel.PRIORITIES).toBe(PRIORITIES);
		expect(barrel.STATUS_CATEGORIES).toBe(STATUS_CATEGORIES);
		expect(PRIORITIES).toEqual(["urgent", "high", "medium", "low", "none"]);
	});
});
