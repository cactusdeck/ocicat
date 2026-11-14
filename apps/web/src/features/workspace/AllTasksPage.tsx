import { WORKSPACE_DEFAULTS } from "../views/defaults";
import { WorkspaceTasks } from "./WorkspaceTasks";

/** "Todas las tareas": every task of the projects I can read, grouped by project, latest first. */
export default function AllTasksPage() {
	return <WorkspaceTasks kind="all" defaults={WORKSPACE_DEFAULTS.all} />;
}
