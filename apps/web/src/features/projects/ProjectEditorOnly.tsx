import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { useShell } from "../shell/ShellContext";
import { useCurrentProject } from "./ProjectContext";

/** Wraps pages that change a project: guests and archived projects go back to the task list. */
export function ProjectEditorOnly({ children }: { children: ReactNode }) {
	const { workspace, isGuest } = useShell();
	const project = useCurrentProject();
	if (!workspace) return <Navigate to="/" replace />;
	if (isGuest || project.archivedAt !== null) {
		return <Navigate to={`/w/${workspace.slug}/p/${project.key}`} replace />;
	}
	return children;
}
