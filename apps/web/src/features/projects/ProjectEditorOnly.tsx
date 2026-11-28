import { type ReactNode, useState } from "react";
import { Navigate } from "react-router";
import { useShell } from "../shell/ShellContext";
import { useCurrentProject } from "./ProjectContext";
import { useProjectRights } from "./useProjectRights";

/**
 * Wraps pages that change a project: whoever may not manage it (unless readers are allowed) and
 * archived projects (unless allowed) go back to the task list.
 */
export function ProjectEditorOnly({
	children,
	allowReaders = false,
	allowArchived = false,
}: {
	children: ReactNode;
	/** For pages anyone who reads the project may open (the page itself then shows what they cannot change). */
	allowReaders?: boolean;
	/** For a frame whose pages decide for themselves (each wraps itself again where it must). */
	allowArchived?: boolean;
}) {
	const { workspace } = useShell();
	const project = useCurrentProject();
	const rights = useProjectRights(project);
	// Decided on entry only: archiving from inside these pages must not bounce the
	// person back to the project while they are being sent to the workspace.
	const [entry] = useState(() => ({
		id: project.id,
		archived: project.archivedAt !== null,
	}));
	const archived =
		entry.id === project.id ? entry.archived : project.archivedAt !== null;
	if (!workspace) return <Navigate to="/" replace />;
	if ((!rights.manage && !allowReaders) || (archived && !allowArchived)) {
		return <Navigate to={`/w/${workspace.slug}/p/${project.key}`} replace />;
	}
	return children;
}
