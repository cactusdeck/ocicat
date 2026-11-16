import { z } from "zod";
import {
	DUE_BUCKETS,
	FILTER_FIELDS,
	GROUP_FIELDS,
	PRIORITIES,
	SORT_FIELDS,
	STATUS_CATEGORIES,
	TASK_TYPES,
} from "../filterFields";
import { trimmed } from "./common";
import { CalendarDate, TaskPageDTO } from "./task";

export const FilterField = z.enum(FILTER_FIELDS);
export type FilterField = z.infer<typeof FilterField>;

export const MAX_FILTER_VALUES = 50;
export const MAX_FILTER_CONDITIONS = 10;

/** Closed value lists. Other fields take ids ("me"/"none" included), checked in `core`. */
const CLOSED: Partial<Record<FilterField, readonly string[]>> = {
	statusCategory: STATUS_CATEGORIES,
	priority: PRIORITIES,
	due: DUE_BUCKETS,
	type: TASK_TYPES,
};

/** `cf:` + the id of a custom field (select or person); the id is checked in `core` when the filter runs. */
export const CUSTOM_FIELD_FILTER_PREFIX = "cf:";
export const isCustomFieldFilter = (field: string): boolean =>
	field.startsWith(CUSTOM_FIELD_FILTER_PREFIX) &&
	field.length > CUSTOM_FIELD_FILTER_PREFIX.length;
const CustomFieldFilterField = z
	.string()
	.max(110)
	.refine(isCustomFieldFilter, { message: "Not a filter field" });

export const FilterCondition = z
	.object({
		field: z.union([FilterField, CustomFieldFilterField]),
		op: z.enum(["is", "is_not"]),
		values: z.array(z.string().min(1).max(100)).min(1).max(MAX_FILTER_VALUES),
	})
	.superRefine((c, ctx) => {
		const closed = CLOSED[c.field as FilterField];
		const seen = new Set<string>();
		c.values.forEach((v, i) => {
			if (seen.has(v)) {
				ctx.addIssue({
					code: "custom",
					path: ["values", i],
					message: "Repeated value",
				});
			}
			seen.add(v);
			if (closed && !closed.includes(v)) {
				ctx.addIssue({
					code: "custom",
					path: ["values", i],
					message: `Not a valid ${c.field}; valid values: ${closed.join(", ")}`,
					params: { valid: closed },
				});
			}
		});
	});
export type FilterCondition = z.infer<typeof FilterCondition>;

export const TaskFilter = z
	.object({
		conditions: z.array(FilterCondition).max(MAX_FILTER_CONDITIONS),
		q: trimmed(1, 200).optional(),
	})
	.superRefine((f, ctx) => {
		const seen = new Set<string>();
		f.conditions.forEach((c, i) => {
			if (seen.has(c.field)) {
				ctx.addIssue({
					code: "custom",
					path: ["conditions", i, "field"],
					message: "Each field can appear only once",
				});
			}
			seen.add(c.field);
		});
	});
export type TaskFilter = z.infer<typeof TaskFilter>;

export const EMPTY_FILTER: TaskFilter = { conditions: [] };

export const SortField = z.enum(SORT_FIELDS);
export type SortField = z.infer<typeof SortField>;
export const TaskSort = z.object({
	field: SortField,
	dir: z.enum(["asc", "desc"]),
});
export type TaskSort = z.infer<typeof TaskSort>;

export const GroupField = z.enum(GROUP_FIELDS);
export type GroupField = z.infer<typeof GroupField>;
const RealGroupField = GroupField.exclude(["none"]);

/** Fields whose "no value" group has a null key. */
const NULLABLE_GROUPS: readonly string[] = [
	"assignee",
	"label",
	"cycle",
	"milestone",
];

export const SearchTasksInput = z
	.object({
		workspaceId: z.string(),
		projectId: z.string().optional(),
		filter: TaskFilter,
		sort: TaskSort,
		/** "Only this group"; a null key is the group without a value. */
		within: z
			.object({
				field: RealGroupField,
				key: z.string().min(1).max(100).nullable(),
			})
			.optional(),
		today: CalendarDate,
		/** Only tasks with a due date on or before this day (MCP `search_issues`). */
		dueBefore: CalendarDate.optional(),
		cursor: z.string().optional(),
		limit: z.number().int().min(1).max(200).default(50),
	})
	.superRefine((v, ctx) => {
		if (
			v.within &&
			v.within.key === null &&
			!NULLABLE_GROUPS.includes(v.within.field)
		) {
			ctx.addIssue({
				code: "custom",
				path: ["within", "key"],
				message:
					"Only assignee, label, cycle and milestone groups can be empty",
			});
		}
	});
export type SearchTasksInput = z.infer<typeof SearchTasksInput>;

/** `total` = tasks that match; `scopeTotal` = every task in scope. */
export const SearchTasksDTO = TaskPageDTO.extend({
	scopeTotal: z.number(),
	/** `cf:` conditions left out because their field no longer exists. */
	ignoredConditions: z.array(z.string()).optional(),
});
export type SearchTasksDTO = z.infer<typeof SearchTasksDTO>;

export const CountTasksInput = z.object({
	workspaceId: z.string(),
	projectId: z.string().optional(),
	filter: TaskFilter,
	today: CalendarDate,
	groupBy: RealGroupField,
});
export type CountTasksInput = z.infer<typeof CountTasksInput>;

export const TaskCountsDTO = z.object({
	total: z.number(),
	scopeTotal: z.number(),
	groups: z.array(z.object({ key: z.string().nullable(), count: z.number() })),
});
export type TaskCountsDTO = z.infer<typeof TaskCountsDTO>;
