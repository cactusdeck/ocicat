import type {
	LabelDTO,
	PersonDTO,
	StatusCategory,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { Link } from "react-router";
import { useLocale, useT } from "../../i18n";
import { Avatar, colorVars } from "../../ui";
import { CalendarIcon, PRIORITY_ICON_COMPONENTS } from "../../ui/icons";
import styles from "./Tasks.module.css";
import { formatCalendarDate, todayISO } from "./taskDates";

/** What a row needs to name ids: shared by all rows of the page, built once. */
export interface TaskLookups {
	slug: string;
	people: ReadonlyMap<string, PersonDTO>;
	labels: ReadonlyMap<string, LabelDTO>;
}

const MAX_LABELS = 3;
const MAX_AVATARS = 3;

/** One task in a list: reference, priority, title and the small facts that fit on a line. */
export function TaskRow({
	task,
	category,
	lookups,
}: {
	task: TaskSummaryDTO;
	/** The category of the task's status: finished tasks are never overdue. */
	category: StatusCategory;
	lookups: TaskLookups;
}) {
	const t = useT();
	const { locale } = useLocale();
	const Priority = PRIORITY_ICON_COMPONENTS[task.priority];
	const labels = task.labelIds.flatMap((id) => lookups.labels.get(id) ?? []);
	const shownLabels = labels.slice(0, MAX_LABELS);
	const hiddenLabels = labels.slice(MAX_LABELS);
	const names = task.assigneeIds.map(
		(id) => lookups.people.get(id)?.name ?? t("tasks.row.unknownPerson"),
	);
	const overdue =
		task.dueDate !== null &&
		task.dueDate < todayISO() &&
		category !== "done" &&
		category !== "canceled";
	return (
		<li className={styles.row}>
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
			<Link to={`/w/${lookups.slug}/t/${task.ref}`} className={styles.title}>
				{task.title}
			</Link>
			{labels.length > 0 ? (
				<span className={styles.labels}>
					{shownLabels.map((label) => (
						<span
							key={label.id}
							className={styles.label}
							style={colorVars(label.color)}
						>
							{label.name}
						</span>
					))}
					{hiddenLabels.length > 0 ? (
						<span
							className={styles.moreLabels}
							title={hiddenLabels.map((l) => l.name).join(", ")}
						>
							+{hiddenLabels.length}
						</span>
					) : null}
				</span>
			) : null}
			{task.subtasks.total > 0 ? (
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
			) : null}
			{task.dueDate ? (
				<span className={styles.due} data-overdue={overdue || undefined}>
					<CalendarIcon size={13} />
					<span className={styles.srOnly}>{t("tasks.row.dueDate")}: </span>
					<time dateTime={task.dueDate}>
						{formatCalendarDate(task.dueDate, locale)}
					</time>
					{overdue ? (
						<span className={styles.srOnly}> ({t("tasks.row.overdue")})</span>
					) : null}
				</span>
			) : null}
			{names.length > 0 ? (
				<span className={styles.avatars}>
					{names.slice(0, MAX_AVATARS).map((name, i) => (
						<Avatar
							// The same person is never listed twice; the position keeps unknown ones apart.
							key={task.assigneeIds[i]}
							name={name}
							src={
								lookups.people.get(task.assigneeIds[i] ?? "")?.avatarUrl ?? null
							}
							size="sm"
						/>
					))}
					{names.length > MAX_AVATARS ? (
						<span
							role="img"
							className={styles.moreAvatars}
							aria-label={t("tasks.row.moreAssignees", {
								count: names.length - MAX_AVATARS,
								names: names.slice(MAX_AVATARS).join(", "),
							})}
						>
							+{names.length - MAX_AVATARS}
						</span>
					) : null}
				</span>
			) : null}
		</li>
	);
}
