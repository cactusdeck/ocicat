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
