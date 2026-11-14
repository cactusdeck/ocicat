import type { ReactNode } from "react";
import NotFound from "../shell/NotFound";
import { useShell } from "../shell/ShellContext";

/** Installation administration: anyone else sees the same "not found" as for an address that does not exist. */
export function InstanceAdminOnly({ children }: { children: ReactNode }) {
	const { me } = useShell();
	return me.user.isInstanceAdmin ? children : <NotFound />;
}
