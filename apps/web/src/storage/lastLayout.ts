import type { Layout } from "@cactusdeck/pulso-shared";

const key = (projectId: string) => `pulso.layout.${projectId}`;

/**
 * Where a layout is remembered for one of the workspace's pages ("Mis tareas", "Todas las tareas"),
 * next to the projects' (which use their id).
 */
export const workspacePage = (workspaceId: string, kind: "mine" | "all") =>
	`${workspaceId}:${kind}`;

/**
 * The layout (list or board) a person last used in a project (by id) or a page of the workspace
 * (`workspacePage`), if the browser remembered it.
 */
export function readLastLayout(projectId: string): Layout | null {
	try {
		const value = localStorage.getItem(key(projectId));
		return value === "list" || value === "board" ? value : null;
	} catch {
		return null;
	}
}

export function writeLastLayout(projectId: string, layout: Layout): void {
	try {
		localStorage.setItem(key(projectId), layout);
	} catch {
		// the choice just will not be remembered
	}
}
