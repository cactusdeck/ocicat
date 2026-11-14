import type { MeDTO, Role, WorkspaceDTO } from "@cactusdeck/pulso-shared";
import { createContext, useContext } from "react";

export interface ShellValue {
	me: MeDTO;
	/** The workspace being looked at (null for a person who belongs to none). */
	workspace: WorkspaceDTO | null;
	role: Role | null;
	isAdmin: boolean;
	/** Guests only read the workspace: no member list, teams or admin settings. */
	isGuest: boolean;
	/** Whoever is not a guest may start projects (one place to change if the policy does). */
	canCreateProjects: boolean;
	/** An installation admin looking at a space they do not belong to: everything open, nothing joined. */
	asInstanceAdmin: boolean;
}

export const ShellContext = createContext<ShellValue | null>(null);

export function useShell(): ShellValue {
	const value = useContext(ShellContext);
	if (!value) throw new Error("useShell must be used inside the app shell");
	return value;
}
