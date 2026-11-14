import { WORKSPACE_DEFAULTS } from "../views/defaults";
import { WorkspaceTasks } from "./WorkspaceTasks";

/** "Mis tareas": my open tasks across the projects, grouped by project, soonest due first. */
export default function MyTasksPage() {
	return <WorkspaceTasks kind="mine" defaults={WORKSPACE_DEFAULTS.mine} />;
}
