// Zod-free lists shared by the schemas and the web's initial chunk.
export { PRIORITIES } from "./priorities";
export { STATUS_CATEGORIES } from "./statusCategories";
export { TASK_TYPES } from "./taskTypes";

export const FILTER_FIELDS = [
	"status",
	"statusCategory",
	"assignee",
	"label",
	"priority",
	"project",
	"due",
	"type",
	"epic",
	/** Values: a cycle id, `none`, `current` or `backlog`. */
	"cycle",
	/** Values: a milestone id or `none`. Not for guests. */
	"milestone",
] as const;

export const SORT_FIELDS = [
	"rank",
	"priority",
	"dueDate",
	"createdAt",
	"updatedAt",
	"title",
	"number",
] as const;

export const GROUP_FIELDS = [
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
] as const;

/** What a board can use as swimlanes (`ViewConfig.lanes`, besides "none"). */
export const LANE_FIELDS = ["assignee", "epic", "project"] as const;
/** Lanes shown at most; the rest go to "Otros". */
export const MAX_LANES = 50;

export const LAYOUTS = ["board", "list"] as const;

export const DUE_BUCKETS = [
	"overdue",
	"today",
	"this_week",
	"next_week",
	"later",
	"none",
] as const;
export type DueBucket = (typeof DUE_BUCKETS)[number];

export const MAX_VIEWS_PER_SCOPE = 100;
