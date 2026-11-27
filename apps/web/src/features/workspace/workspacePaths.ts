import type { ViewLayout } from "@cactusdeck/pulso-shared";

/** One of the two pages of tasks across projects. */
export type WorkspacePageKind = "mine" | "all";

/** The address of each page's list and board (any other layout is the list: they belong to projects). */
export const workspacePagePath = (
	slug: string,
	kind: WorkspacePageKind,
	layout: ViewLayout,
) =>
	`/w/${slug}/${kind === "mine" ? "my" : "tasks"}${layout === "board" ? "/board" : ""}`;
