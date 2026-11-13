import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { useShell } from "../shell/ShellContext";

const PROFILE = "/settings/profile";

/** Pages only workspace admins see; a member lands on the members list, a guest on their profile. */
export function AdminOnly({ children }: { children: ReactNode }) {
	const { workspace, isAdmin, isGuest } = useShell();
	if (!workspace) return <Navigate to="/" replace />;
	if (isGuest) return <Navigate to={PROFILE} replace />;
	if (!isAdmin) {
		return <Navigate to={`/w/${workspace.slug}/settings/members`} replace />;
	}
	return children;
}

/** Pages for people who can see the workspace's people (members and admins); guests go to their profile. */
export function NotGuest({ children }: { children: ReactNode }) {
	const { workspace, isGuest } = useShell();
	if (!workspace) return <Navigate to="/" replace />;
	if (isGuest) return <Navigate to={PROFILE} replace />;
	return children;
}
