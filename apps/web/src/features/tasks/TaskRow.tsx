import type {
	LabelDTO,
	PersonDTO,
	ProjectBriefDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { Link } from "react-router";
import { useT } from "../../i18n";
import { PRIORITY_ICON_COMPONENTS } from "../../ui/icons";
import { type MoveControl, MoveMenu } from "../board/MoveMenu";
import { ProjectBadge } from "../projects/ProjectBadge";
import { peekClick, usePeekOpener } from "./PeekProvider";
import {
	AgentEditedMark,
	AssigneeAvatars,
	DueDate,
	SubtaskProgress,
	TaskLabels,
} from "./TaskBits";
import styles from "./Tasks.module.css";

/** What a row needs to name ids: shared by all rows of the page, built once. */
export interface TaskLookups {
	slug: string;
	people: ReadonlyMap<string, PersonDTO>;
	labels: ReadonlyMap<string, LabelDTO>;
	/** Set where tasks of several projects mix: each row then shows its project. */
	projects?: ReadonlyMap<string, ProjectBriefDTO>;
}

/** One task in a list: reference, priority, title and the small facts that fit on a line. */
export function TaskRow({
	task,
	lookups,
	move,
}: {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	/** The "Mover" menu; left out when the person cannot move tasks here. */
	move?: MoveControl | undefined;
}) {
	const t = useT();
	const Priority = PRIORITY_ICON_COMPONENTS[task.priority];
	const peek = usePeekOpener();
	const project = lookups.projects?.get(task.projectId);
	return (
		<li className={styles.row} data-task-id={task.id}>
			<span className={styles.ref}>{task.ref}</span>
			<span
				role="img"
				className={styles.priority}
				aria-label={t("tasks.row.priority", {
					name: t(`priority.${task.priority}`),
				})}
			>
				<Priority size={14} />
			</span>
			<Link
				to={`/w/${lookups.slug}/t/${task.ref}`}
				className={styles.title}
				data-task-link
				onClick={(event) => peekClick(event, peek, task.ref)}
			>
				{task.title}
			</Link>
			<AgentEditedMark task={task} />
			{project ? (
				<span className={styles.project}>
					<ProjectBadge project={project} />
				</span>
			) : null}
			<TaskLabels task={task} lookups={lookups} />
			<SubtaskProgress task={task} />
			<DueDate task={task} />
			<AssigneeAvatars task={task} lookups={lookups} />
			{move ? <MoveMenu task={task} move={move} /> : null}
		</li>
	);
}
