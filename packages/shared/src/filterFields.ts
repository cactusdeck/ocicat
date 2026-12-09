// Zod-free lists shared by the schemas and the web's initial chunk.
import { EXTENSION_ID } from "./extensionId";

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

/**
 * What follows `ext:` in a view's layout that an extension brings:
 * `<extension id>.<layout name>`, both lowercase (`ext:sample.table`). The id
 * is `EXTENSION_ID` (no hyphen); the name may have one.
 */
export const EXT_LAYOUT = new RegExp(
	`^${EXTENSION_ID.source.slice(1, -1)}\\.[a-z][a-z0-9-]{1,30}$`,
);

/** True for a layout of Ocicat's own (`board`, `list`); false for an extension's `ext:…`. */
export function isBuiltInLayout(
	layout: string,
): layout is (typeof LAYOUTS)[number] {
	return (LAYOUTS as readonly string[]).includes(layout);
}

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
