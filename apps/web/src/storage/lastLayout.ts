import type { Layout } from "@cactusdeck/pulso-shared";

const key = (projectId: string) => `pulso.layout.${projectId}`;

/** The layout (list or board) a person last used in a project, if the browser remembered it. */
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
