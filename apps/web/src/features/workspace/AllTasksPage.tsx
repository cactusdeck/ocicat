import { WorkspaceTasks } from "./WorkspaceTasks";

/** "Todas las tareas": every task of the projects I can read, as a list (latest first) or a board. */
export default function AllTasksPage({
	layout = "list",
}: {
	layout?: "list" | "board";
}) {
	return <WorkspaceTasks kind="all" layout={layout} />;
}
