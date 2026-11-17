import { WorkspaceTasks } from "./WorkspaceTasks";

/** "Mis tareas": my tasks across the projects, as a list (open ones, soonest due first) or a board. */
export default function MyTasksPage({
	layout = "list",
}: {
	layout?: "list" | "board";
}) {
	return <WorkspaceTasks kind="mine" layout={layout} />;
}
