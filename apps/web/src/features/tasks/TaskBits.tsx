import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { useProjectEpics } from "../../api/search";
import { useToday } from "../../api/today";
import { type MessageKey, useLocale, useT } from "../../i18n";
import { Avatar, colorVars } from "../../ui";
import { AlertIcon, BotIcon, CalendarIcon } from "../../ui/icons";
import { useShell } from "../shell/ShellContext";
import type { TaskLookups } from "./TaskRow";
import styles from "./Tasks.module.css";
import { TypeIcon } from "./TypeIcon";
import { formatCalendarDate } from "./taskDates";

const MAX_LABELS = 3;
const MAX_AVATARS = 3;

/** The label chips of a task (the first `max`, then "+n"); nothing when it has none. */
export function TaskLabels({
	task,
	lookups,
	max = MAX_LABELS,
}: {
	task: TaskSummaryDTO;
	lookups: Pick<TaskLookups, "labels">;
	max?: number;
}) {
	const labels = task.labelIds.flatMap((id) => lookups.labels.get(id) ?? []);
	if (labels.length === 0) return null;
	const hidden = labels.slice(max);
	return (
		<span className={styles.labels}>
			{labels.slice(0, max).map((label) => (
				<span
					key={label.id}
					className={styles.label}
					style={colorVars(label.color)}
				>
					{label.name}
				</span>
			))}
			{hidden.length > 0 ? (
				<span
					className={styles.moreLabels}
					title={hidden.map((l) => l.name).join(", ")}
				>
					+{hidden.length}
				</span>
			) : null}
		</span>
	);
}

/** "2/5" with a spoken version; nothing when the task has no sub-tasks. */
export function SubtaskProgress({ task }: { task: TaskSummaryDTO }) {
	const t = useT();
	if (task.subtasks.total === 0) return null;
	return (
		<span className={styles.progress}>
			<span aria-hidden="true">
				{task.subtasks.done}/{task.subtasks.total}
			</span>
			<span className={styles.srOnly}>
				{t("tasks.row.subtasks", {
					done: task.subtasks.done,
					total: task.subtasks.total,
				})}
			</span>
		</span>
	);
}

/** A small bot: the latest change to this task came through MCP. Nothing when it did not. */
export function AgentEditedMark({ task }: { task: TaskSummaryDTO }) {
	const t = useT();
	if (!task.editedByAgent) return null;
	return (
		<span
			role="img"
			className={styles.agentMark}
			aria-label={t("agentMark.label")}
			title={t("agentMark.label")}
		>
			<BotIcon size={14} />
		</span>
	);
}

/** The due date, in red and spoken as overdue when it has passed and the task is not finished. */
export function DueDate({ task }: { task: TaskSummaryDTO }) {
	const t = useT();
	const { locale } = useLocale();
	// From the shared day clock, not read while drawing: a card that is not drawn again (its task did
	// not change) still turns overdue at midnight.
	const today = useToday();
	if (!task.dueDate) return null;
	// Overdue = the date has passed and the task is not finished (the same rule as the server's filter).
	const overdue = task.dueDate < today && task.completedAt === null;
	return (
		<span className={styles.due} data-overdue={overdue || undefined}>
			{/* Not by colour alone (WCAG 1.4.1): an overdue date also swaps its icon. */}
			{overdue ? (
				<AlertIcon size={13} data-overdue-icon="" />
			) : (
				<CalendarIcon size={13} />
			)}
			<span className={styles.srOnly}>{t("tasks.row.dueDate")}: </span>
			<time dateTime={task.dueDate}>
				{formatCalendarDate(task.dueDate, locale)}
			</time>
			{overdue ? (
				<span className={styles.srOnly}> ({t("tasks.row.overdue")})</span>
			) : null}
		</span>
	);
}

/** The assignees' avatars, the main one first, then "+n"; nothing when nobody is assigned. */
export function AssigneeAvatars({
	task,
	lookups,
}: {
	task: TaskSummaryDTO;
	lookups: Pick<TaskLookups, "people">;
}) {
	const t = useT();
	const ids = [
		...task.assigneeIds.filter((id) => id === task.primaryAssigneeId),
		...task.assigneeIds.filter((id) => id !== task.primaryAssigneeId),
	];
	if (ids.length === 0) return null;
	const name = (id: string) =>
		lookups.people.get(id)?.name ?? t("tasks.row.unknownPerson");
	return (
		<span className={styles.avatars}>
			{ids.slice(0, MAX_AVATARS).map((id) => (
				<Avatar
					key={id}
					name={name(id)}
					src={lookups.people.get(id)?.avatarUrl ?? null}
					agent={lookups.people.get(id)?.kind === "agent"}
					color={lookups.people.get(id)?.avatarColor}
					size="sm"
				/>
			))}
			{ids.length > MAX_AVATARS ? (
				<span
					role="img"
					className={styles.moreAvatars}
					aria-label={t("tasks.row.moreAssignees", {
						count: ids.length - MAX_AVATARS,
						names: ids.slice(MAX_AVATARS).map(name).join(", "),
					})}
				>
					+{ids.length - MAX_AVATARS}
				</span>
			) : null}
		</span>
	);
}

/** The icon of the task's type with its name for screen readers; nothing for a plain task. */
export function TypeMark({ task }: { task: TaskSummaryDTO }) {
	const t = useT();
	if (task.type === "task") return null;
	const name = t(`task.type.${task.type}` satisfies MessageKey);
	return (
		<span
			role="img"
			className={styles.typeMark}
			aria-label={t("tasks.row.type", { name })}
			title={name}
		>
			<TypeIcon type={task.type} />
		</span>
	);
}

/**
 * The short name of the task's epic, or of its parent's (marked "de la tarea padre": shown, not stored).
 * The names come from one query per project (shared by every row and card of it); nothing is drawn
 * for a task without an epic or while the name is unknown.
 */
export function EpicName({ task }: { task: TaskSummaryDTO }) {
	const t = useT();
	const { workspace } = useShell();
	const epicId = task.epicId ?? task.parentEpicId;
	const inherited = task.epicId === null;
	const epics = useProjectEpics(workspace?.id, task.projectId, epicId !== null);
	const epic = epics.data?.find((e) => e.id === epicId);
	if (!epic) return null;
	const from = t("task.epic.fromParent");
	return (
		<span
			className={
				inherited
					? `${styles.epicName} ${styles.epicInherited}`
					: styles.epicName
			}
			title={inherited ? `${epic.title} · ${from}` : epic.title}
		>
			<TypeIcon type="epic" size={12} />
			<span>
				<span className={styles.srOnly}>{t("tasks.row.epic")}: </span>
				{epic.title}
				{inherited ? (
					<>
						{" "}
						<span>{from}</span>
					</>
				) : null}
			</span>
		</span>
	);
}
