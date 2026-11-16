import type { TaskRefDTO } from "@cactusdeck/pulso-shared";
import { ProjectBadge } from "../projects/ProjectBadge";
import styles from "./Tasks.module.css";

/** How a task shows up outside its own project: project icon, reference and title. */
export function TaskChip({ task }: { task: TaskRefDTO }) {
	return (
		<span className={styles.chip}>
			<ProjectBadge project={task.project} compact />{" "}
			<span className={styles.ref}>{task.ref}</span>{" "}
			<span className={styles.chipTitle}>{task.title}</span>
		</span>
	);
}
