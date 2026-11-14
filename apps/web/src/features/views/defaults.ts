import type { Layout, ViewConfig } from "@cactusdeck/pulso-shared";

/** What a project's list and board show when the address says nothing: every task, in the project's own order. */
export const PROJECT_DEFAULTS: Record<Layout, ViewConfig> = {
	list: {
		layout: "list",
		filter: { conditions: [] },
		sort: { field: "rank", dir: "asc" },
		groupBy: "status",
	},
	board: {
		layout: "board",
		filter: { conditions: [] },
		sort: { field: "rank", dir: "asc" },
		groupBy: "status",
	},
};

/**
 * What the two pages across projects show when the address says nothing. Both are lists grouped by
 * project (statuses belong to each project, so there are no common columns). "Mis tareas" starts
 * with the open tasks assigned to the person, soonest due first; "Todas las tareas" with everything,
 * the most recently touched first.
 */
export const WORKSPACE_DEFAULTS: Record<"mine" | "all", ViewConfig> = {
	mine: {
		layout: "list",
		filter: {
			conditions: [
				{ field: "assignee", op: "is", values: ["me"] },
				{ field: "statusCategory", op: "is_not", values: ["done", "canceled"] },
			],
		},
		sort: { field: "dueDate", dir: "asc" },
		groupBy: "project",
	},
	all: {
		layout: "list",
		filter: { conditions: [] },
		sort: { field: "updatedAt", dir: "desc" },
		groupBy: "project",
	},
};
