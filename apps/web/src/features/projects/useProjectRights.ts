import type { ProjectDetailDTO, ProjectRights } from "@cactusdeck/pulso-shared";
import { useShell } from "../shell/ShellContext";

export interface ViewerRights extends ProjectRights {
	/** False until the server has said (no project yet, or an answer from before `rights`). */
	known: boolean;
}

/**
 * What the person may do in a project, as its details say (`rights`, the server's rules with any
 * extension policy). Until they say, the workspace role decides as it always has: a guest reads and
 * comments, anyone else may do everything. It does not look at the archive: pages add it on top.
 */
export function rightsOf(
	project: Pick<ProjectDetailDTO, "rights"> | undefined,
	isGuest: boolean,
): ViewerRights {
	const said = project?.rights;
	if (said) return { ...said, known: true };
	return { comment: true, write: !isGuest, manage: !isGuest, known: false };
}

/** `rightsOf` for the person looking (see there), for a project's details that may still be loading. */
export function useProjectRights(
	project: Pick<ProjectDetailDTO, "rights"> | undefined,
): ViewerRights {
	// The fallback before the server's word: the workspace role, as before `rights` existed.
	const { isGuest } = useShell();
	return rightsOf(project, isGuest);
}
