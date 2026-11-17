import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import type { HTMLAttributes, Ref } from "react";
import { Link } from "react-router";
import { useDensity } from "../../app/density";
import { useT } from "../../i18n";
import { colorVars } from "../../ui";
import { PriorityIcon } from "../../ui/PriorityIcon";
import { ProjectBadge } from "../projects/ProjectBadge";
import { peekClick, usePeekOpener } from "../tasks/PeekProvider";
import {
	AgentEditedMark,
	AssigneeAvatars,
	DueDate,
	EpicName,
	SubtaskProgress,
	TaskLabels,
	TypeMark,
} from "../tasks/TaskBits";
import type { TaskLookups } from "../tasks/TaskRow";
import taskStyles from "../tasks/Tasks.module.css";
import styles from "./Board.module.css";
import { type MoveControl, MoveMenu } from "./MoveMenu";

/** A compact card leaves out the epic's name and shows at most this many labels before "+n". */
const COMPACT_LABELS = 2;

export interface TaskCardProps extends HTMLAttributes<HTMLLIElement> {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	/** The "Mover" menu; left out when the person cannot move tasks here. */
	move?: MoveControl | undefined;
	/** Reaches the `<li>`, so something that drags it can hold on to it. */
	ref?: Ref<HTMLLIElement>;
}

/**
 * One task on the board. The whole card is the link to the task (the title's link stretches over
 * it); the "Mover" button sits above that. Extra props and the ref go to the `<li>`, and nothing
 * here takes pointer events, so a drag can start anywhere on it.
 */
export function TaskCard({ task, lookups, move, ref, ...rest }: TaskCardProps) {
	const t = useT();
	const peek = usePeekOpener();
	// On a board that mixes projects each card says which, and its status there.
	const project = lookups.projects?.get(task.projectId);
	const status = lookups.statuses?.get(task.statusId);
	const compact = useDensity().density === "compact";
	return (
		<li
			data-task-id={task.id}
			{...rest}
			ref={ref}
			className={styles.card}
			data-pending={move?.pending || undefined}
		>
			<div className={styles.cardTop}>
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
				{move ? <MoveMenu task={task} move={move} /> : null}
			</div>
			<Link
				to={`/w/${lookups.slug}/t/${task.ref}`}
				className={styles.cardTitle}
				data-task-link
				onClick={(event) => peekClick(event, peek, task.ref)}
			>
				{task.title}
			</Link>
			{project || status ? (
				<div className={styles.cardContext}>
					{project ? <ProjectBadge project={project} /> : null}
					{status ? (
						<span className={styles.cardStatus} style={colorVars(status.color)}>
							<span className={styles.dot} aria-hidden="true" />
							<span className={taskStyles.srOnly}>
								{t("board.card.status")}:{" "}
							</span>
							{status.name}
						</span>
					) : null}
				</div>
			) : null}
			{compact ? null : <EpicName task={task} />}
			<TaskLabels
				task={task}
				lookups={lookups}
				{...(compact ? { max: COMPACT_LABELS } : {})}
			/>
			<div className={styles.cardMeta}>
				<AgentEditedMark task={task} />
				<SubtaskProgress task={task} />
				<DueDate task={task} />
				<AssigneeAvatars task={task} lookups={lookups} />
			</div>
		</li>
	);
}
