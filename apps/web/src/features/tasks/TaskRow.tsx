import type {
	LabelDTO,
	PersonDTO,
	ProjectBriefDTO,
	StatusDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { type HTMLAttributes, memo, type ReactNode, type Ref } from "react";
import { Link } from "react-router";
import { useT } from "../../i18n";
import { PriorityIcon } from "../../ui/PriorityIcon";
import { type MoveControl, MoveMenu } from "../board/MoveMenu";
import { ProjectBadge } from "../projects/ProjectBadge";
import { peekClick, usePeekOpener } from "./PeekProvider";
import {
	AgentEditedMark,
	AssigneeAvatars,
	DueDate,
	EpicName,
	SubtaskProgress,
	TaskLabels,
	TypeMark,
} from "./TaskBits";
import styles from "./Tasks.module.css";

/** What a row needs to name ids: shared by all rows of the page, built once. */
export interface TaskLookups {
	slug: string;
	people: ReadonlyMap<string, PersonDTO>;
	labels: ReadonlyMap<string, LabelDTO>;
	/** Set where tasks of several projects mix: each row then shows its project. */
	projects?: ReadonlyMap<string, ProjectBriefDTO>;
	/** Set on the workspace's board: each card shows its status (its project's own). */
	statuses?: ReadonlyMap<string, Pick<StatusDTO, "name" | "color">>;
}

interface RowContent {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	/** The "Mover" menu; left out when the person cannot move tasks here. */
	move?: MoveControl | undefined;
	/** Another menu in its place (the backlog's "Mover a ciclo"); `move` wins when both are given. */
	menu?: ReactNode;
}

/** One task in a list: reference, priority, title and the small facts that fit on a line. */
export function TaskRow({
	task,
	lookups,
	move,
	menu,
	ref,
	...rest
}: HTMLAttributes<HTMLLIElement> &
	RowContent & {
		/** Reaches the `<li>`, so something that drags it can hold on to it. */
		ref?: Ref<HTMLLIElement>;
	}) {
	return (
		<li {...rest} ref={ref} className={styles.row} data-task-id={task.id}>
			<TaskRowContent task={task} lookups={lookups} move={move} menu={menu} />
		</li>
	);
}

/**
 * What a row shows, apart from its `<li>`: drawn again only when the task, the lookups or the menu
 * change. A long list whose rows are redrawn for something else (a drag going on around them, which
 * only moves the `<li>`) then costs a comparison per row, not the whole row.
 */
const TaskRowContent = memo(function TaskRowContent({
	task,
	lookups,
	move,
	menu,
}: RowContent) {
	const t = useT();
	const peek = usePeekOpener();
	const project = lookups.projects?.get(task.projectId);
	return (
		<>
			<span className={styles.ref}>{task.ref}</span>
			<span
				role="img"
				className={styles.priority}
				aria-label={t("tasks.row.priority", {
					name: t(`priority.${task.priority}`),
				})}
			>
				<PriorityIcon priority={task.priority} size={14} />
			</span>
			<TypeMark task={task} />
			<Link
				to={`/w/${lookups.slug}/t/${task.ref}`}
				className={styles.title}
				data-task-link
				onClick={(event) => peekClick(event, peek, task.ref)}
			>
				{task.title}
			</Link>
			<AgentEditedMark task={task} />
			<EpicName task={task} />
			{project ? (
				<span className={styles.project}>
					<ProjectBadge project={project} />
				</span>
			) : null}
			<TaskLabels task={task} lookups={lookups} />
			<SubtaskProgress task={task} />
			<DueDate task={task} />
			<AssigneeAvatars task={task} lookups={lookups} />
			{move ? <MoveMenu task={task} move={move} /> : menu}
		</>
	);
});
