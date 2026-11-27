import {
	isBuiltInLayout,
	type Layout,
	type ViewConfig,
	type ViewLayout,
} from "@cactusdeck/pulso-shared";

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

/** A project layout's defaults; an extension's layout is written against the list's. */
export const projectDefaultsOf = (layout: ViewLayout): ViewConfig =>
	PROJECT_DEFAULTS[isBuiltInLayout(layout) ? layout : "list"];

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

/**
 * The board of each page across projects: a column per category of status. "Mis tareas" shows the
 * person's tasks of every category (the board is where they reach "Hecho"); "Todas las tareas"
 * everything. The order is each list's.
 */
export const WORKSPACE_BOARD_DEFAULTS: Record<"mine" | "all", ViewConfig> = {
	mine: {
		layout: "board",
		filter: {
			conditions: [{ field: "assignee", op: "is", values: ["me"] }],
		},
		sort: { field: "dueDate", dir: "asc" },
		groupBy: "none",
	},
	all: {
		layout: "board",
		filter: { conditions: [] },
		sort: { field: "updatedAt", dir: "desc" },
		groupBy: "none",
	},
};

/** The defaults of each layout of a page across projects (any other layout is the list's). */
export const workspaceDefaultsOf =
	(kind: "mine" | "all") =>
	(layout: ViewLayout): ViewConfig =>
		layout === "board"
			? WORKSPACE_BOARD_DEFAULTS[kind]
			: WORKSPACE_DEFAULTS[kind];
