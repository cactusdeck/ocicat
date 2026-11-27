import { Navigate, useLocation } from "react-router";
import { useExtension } from "../../extensions/Slot";
import { readLastProjectLayout } from "../../storage/lastLayout";
import { ScreenLoading } from "../auth/guards";
import { useCurrentProject } from "./ProjectContext";

/**
 * `/p/:key` goes to the layout the person used last in this project (the board by default). An
 * extension's layout counts while the extension brings it: its chunk is waited for, and without it
 * the board opens.
 */
export default function ProjectIndexRedirect() {
	const project = useCurrentProject();
	const { search } = useLocation();
	const { pending, active } = useExtension();
	const last = readLastProjectLayout(project.id);
	if (last === "list" || last === "board")
		return <Navigate to={{ pathname: last, search }} replace />;
	if (last !== null) {
		const brought = active?.parts.layouts?.some(
			(l) => `ext:${active.id}.${l.name}` === last,
		);
		if (brought)
			return <Navigate to={{ pathname: `view/${last}`, search }} replace />;
		if (pending) return <ScreenLoading />;
	}
	return <Navigate to={{ pathname: "board", search }} replace />;
}
