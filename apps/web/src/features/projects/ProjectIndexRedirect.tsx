import { Navigate, useLocation } from "react-router";
import { readLastLayout } from "../../storage/lastLayout";
import { useCurrentProject } from "./ProjectContext";

/** The layouts that have a route. */
const ROUTED = ["board", "list"] as const;

/** `/p/:key` goes to the layout the person used last in this project (the board by default). */
export default function ProjectIndexRedirect() {
	const project = useCurrentProject();
	const { search } = useLocation();
	const last = readLastLayout(project.id);
	const layout = ROUTED.find((l) => l === last) ?? "board";
	return <Navigate to={{ pathname: layout, search }} replace />;
}
