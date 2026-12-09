import type { Layout, ViewLayout } from "@cactusdeck/pulso-shared";

const key = (projectId: string) => `ocicat.layout.${projectId}`;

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

/**
 * A project's last layout, an extension's (`ext:…`) included: whether one is there, and is that,
 * is for the caller to decide (it compares with what the extension brings).
 */
export function readLastProjectLayout(projectId: string): ViewLayout | null {
	try {
		const value = localStorage.getItem(key(projectId));
		if (value === "list" || value === "board") return value;
		return value?.startsWith("ext:") ? (value as `ext:${string}`) : null;
	} catch {
		return null;
	}
}

export function writeLastLayout(projectId: string, layout: ViewLayout): void {
	try {
		localStorage.setItem(key(projectId), layout);
	} catch {
		// the choice just will not be remembered
	}
}
