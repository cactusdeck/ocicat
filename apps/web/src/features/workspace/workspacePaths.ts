/** One of the two pages of tasks across projects. */
export type WorkspacePageKind = "mine" | "all";

/** The address of each page's list and board. */
export const workspacePagePath = (
	slug: string,
	kind: WorkspacePageKind,
	layout: "list" | "board",
) =>
	`/w/${slug}/${kind === "mine" ? "my" : "tasks"}${layout === "board" ? "/board" : ""}`;
