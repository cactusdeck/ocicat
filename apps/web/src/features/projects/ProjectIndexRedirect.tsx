import { Navigate, useLocation } from "react-router";
import { readLastLayout } from "../../storage/lastLayout";
import { useCurrentProject } from "./ProjectContext";

/** The layouts that have a route today; the board joins them with its own task. */
const ROUTED = ["list"] as const;

/** `/p/:key` goes to the layout the person used last in this project (the list by default). */
export default function ProjectIndexRedirect() {
	const project = useCurrentProject();
	const { search } = useLocation();
	const last = readLastLayout(project.id);
	const layout = ROUTED.find((l) => l === last) ?? "list";
	return <Navigate to={{ pathname: layout, search }} replace />;
}
