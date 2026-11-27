import { type ReactNode, useState } from "react";
import { Navigate } from "react-router";
import { useShell } from "../shell/ShellContext";
import { useCurrentProject } from "./ProjectContext";

/** Wraps pages that change a project: guests (unless allowed) and archived projects (unless allowed) go back to the task list. */
export function ProjectEditorOnly({
	children,
	allowGuests = false,
	allowArchived = false,
}: {
	children: ReactNode;
	/** For pages a guest may read (the page itself then shows what they cannot change). */
	allowGuests?: boolean;
	/** For a frame whose pages decide for themselves (each wraps itself again where it must). */
	allowArchived?: boolean;
}) {
	const { workspace, isGuest } = useShell();
	const project = useCurrentProject();
	// Decided on entry only: archiving from inside these pages must not bounce the
	// person back to the project while they are being sent to the workspace.
	const [entry] = useState(() => ({
		id: project.id,
		archived: project.archivedAt !== null,
	}));
	const archived =
		entry.id === project.id ? entry.archived : project.archivedAt !== null;
	if (!workspace) return <Navigate to="/" replace />;
	if ((isGuest && !allowGuests) || (archived && !allowArchived)) {
		return <Navigate to={`/w/${workspace.slug}/p/${project.key}`} replace />;
	}
	return children;
}
