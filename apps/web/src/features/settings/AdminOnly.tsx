import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { useShell } from "../shell/ShellContext";

/** Pages only workspace admins see; anyone else lands on the members list. */
export function AdminOnly({ children }: { children: ReactNode }) {
	const { workspace, isAdmin } = useShell();
	if (!workspace) return <Navigate to="/" replace />;
	if (!isAdmin) {
		return <Navigate to={`/w/${workspace.slug}/settings/members`} replace />;
	}
	return children;
}
