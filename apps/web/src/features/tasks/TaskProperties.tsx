import {
	type LabelDTO,
	MAX_ASSIGNEES,
	MAX_LABELS,
	type PersonDTO,
	type Priority,
	type ProjectDetailDTO,
	TASK_TYPES,
	type TaskDetailDTO,
	type TaskType,
} from "@ocicat/shared";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import type { TaskPatch } from "../../api/tasks";
import { type MessageKey, useLocale, useT } from "../../i18n";
import { Avatar, colorVars, Field, MultiPicker, Select } from "../../ui";
import { ChevronDownIcon, StarIcon } from "../../ui/icons";
import { formatDate } from "../common/dates";
import { openControl } from "../palette/openControl";
import { keysOf } from "../palette/shortcuts";
import { useShortcut } from "../palette/useShortcuts";
import { useShell } from "../shell/ShellContext";
import { CustomFieldsSection } from "./CustomFieldsSection";
import { CycleField } from "./CycleField";
import { DatesField } from "./DatesField";
import { EpicField } from "./EpicField";
import { EstimateField } from "./EstimateField";
import { MilestoneField } from "./MilestoneField";
import { HIDDEN_PROPERTIES, useMoreDetailsOpen } from "./moreDetails";
import { ParentField } from "./ParentField";
import { type TaskProperty, takePropertyRequest } from "./propertyRequest";
import { priorityOptions, statusOptions } from "./selectOptions";
import styles from "./TaskDetail.module.css";
import { TypeIcon } from "./TypeIcon";

/**
 * The column of properties of a task, each one changing it at once: status, priority, assignees
 * and dates always in view, the rest under «Más detalles» (open or closed as the person last left
 * it), then whatever the caller adds (following) and who created it.
 */
export function TaskProperties({
	task,
	project,
	people,
	labels,
	workspaceId,
	readOnly,
	onChange,
	followSlot,
}: {
	task: TaskDetailDTO;
	project: ProjectDetailDTO | undefined;
	people: PersonDTO[];
	labels: LabelDTO[];
	workspaceId: string;
	readOnly: boolean;
	onChange(patch: TaskPatch): void;
	/** Below the properties: the way to follow the task. */
	followSlot?: ReactNode;
}) {
	const t = useT();
	const { locale } = useLocale();
	// The workspace role, for the workspace's milestones only.
	const { isGuest } = useShell();
	const moreId = useId();
	const [moreOpen, setMoreOpen] = useMoreDetailsOpen();
	const nameOf = (id: string) =>
		people.find((p) => p.id === id)?.name ?? t("task.unknownPerson");
	// Whoever is already assigned stays listed, even if they could not be assigned today.
	const assignable = people.filter(
		(p) =>
			task.assigneeIds.includes(p.id) ||
			(p.hasAccess && p.role !== "guest" && !p.disabled),
	);
	const assigned = task.assigneeIds.map((id) => ({
		id,
		person: people.find((p) => p.id === id),
	}));
	const statuses = project?.statuses ?? [];

	// `s a p t l d` (and a request made from a row of the list) go to the property. One that waits
	// under a closed «Más detalles» opens it first, and is reached once it is drawn.
	const root = useRef<HTMLDivElement>(null);
	const [pending, setPending] = useState<TaskProperty | null>(null);
	useEffect(() => {
		if (pending === null) return;
		setPending(null);
		focusProperty(root.current, pending);
	}, [pending]);
	function go(property: TaskProperty) {
		if (HIDDEN_PROPERTIES.has(property) && !moreOpen) {
			setMoreOpen(true);
			setPending(property);
		} else focusProperty(root.current, property);
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: reads the DOM only; once on arrival
	useEffect(() => {
		const wanted = takePropertyRequest();
		if (wanted && !readOnly) go(wanted);
	}, []);
	const on = (property: TaskProperty) => () => go(property);
	useShortcut("status", on("status"), !readOnly, 1);
	useShortcut("assign", on("assign"), !readOnly, 1);
	useShortcut("priority", on("priority"), !readOnly, 1);
	useShortcut("type", on("type"), !readOnly, 1);
	useShortcut("labels", on("labels"), !readOnly, 1);
	useShortcut("due", on("due"), !readOnly, 1);

	return (
		<div
			ref={root}
			className={styles.props}
			data-more={moreOpen ? "open" : "closed"}
		>
			<div className={styles.primary}>
				<Property name="status">
					<Field label={t("task.status")} shortcut={keysOf("status")}>
						<Select
							value={task.statusId}
							disabled={readOnly || project === undefined}
							onValueChange={(statusId) => onChange({ statusId })}
							options={
								statuses.length > 0
									? statusOptions(statuses)
									: [{ value: task.statusId, label: "" }]
							}
						/>
					</Field>
				</Property>
				<Property name="priority">
					<Field label={t("task.priority")} shortcut={keysOf("priority")}>
						<Select
							value={task.priority}
							disabled={readOnly}
							onValueChange={(priority) =>
								onChange({ priority: priority as Priority })
							}
							options={priorityOptions(t)}
						/>
					</Field>
				</Property>
				<Property name="assign">
					<Field label={t("task.assignees")} shortcut={keysOf("assign")}>
						<MultiPicker
							label={t("task.assignees")}
							filterPlaceholder={t("task.assignees.filter")}
							emptyText={t("task.assignees.none")}
							disabled={readOnly}
							items={assignable.map((p) => ({
								id: p.id,
								label: p.name,
								leading: (
									<Avatar
										name={p.name}
										src={p.avatarUrl}
										size="sm"
										decorative
										agent={p.kind === "agent"}
										color={p.avatarColor}
									/>
								),
							}))}
							selected={task.assigneeIds}
							max={MAX_ASSIGNEES}
							maxText={t("task.assignees.limit", { max: MAX_ASSIGNEES })}
							onToggle={(id, on) =>
								onChange(
									on ? { addAssigneeIds: [id] } : { removeAssigneeIds: [id] },
								)
							}
						/>
					</Field>
				</Property>
				{assigned.length > 0 ? (
					<ul className={styles.assignees}>
						{assigned.map(({ id, person }) => {
							const main = task.primaryAssigneeId === id;
							return (
								<li key={id} className={styles.assignee}>
									<Avatar
										name={nameOf(id)}
										src={person?.avatarUrl ?? null}
										agent={person?.kind === "agent"}
										color={person?.avatarColor}
										size="sm"
										decorative
									/>
									<span className={styles.assigneeName}>{nameOf(id)}</span>
									<button
										type="button"
										className={styles.star}
										aria-pressed={main}
										aria-label={t("task.primary", { name: nameOf(id) })}
										disabled={readOnly}
										onClick={() =>
											onChange({ primaryAssigneeId: main ? null : id })
										}
									>
										<StarIcon size={14} fill={main ? "currentColor" : "none"} />
									</button>
								</li>
							);
						})}
					</ul>
				) : null}
				<div className={styles.property}>
					<DatesField
						start={task.startDate}
						due={task.dueDate}
						readOnly={readOnly}
						onChange={onChange}
					/>
				</div>
				<button
					type="button"
					className={styles.moreToggle}
					aria-expanded={moreOpen}
					aria-controls={moreOpen ? moreId : undefined}
					onClick={() => setMoreOpen(!moreOpen)}
				>
					{t("task.moreDetails")}
					<ChevronDownIcon size={14} className={styles.moreChevron} />
				</button>
			</div>
			{moreOpen ? (
				<div id={moreId} className={styles.more}>
					<Property name="type">
						<Field label={t("task.type")} shortcut={keysOf("type")}>
							<Select
								value={task.type}
								disabled={readOnly}
								onValueChange={(type) => onChange({ type: type as TaskType })}
								options={TASK_TYPES.map((type) => ({
									value: type,
									label: t(`task.type.${type}` satisfies MessageKey),
									icon: <TypeIcon type={type} />,
								}))}
							/>
						</Field>
					</Property>
					{task.type === "epic" ? (
						<EpicTasks task={task} />
					) : (
						<EpicField
							projectId={task.projectId}
							project={project}
							workspaceId={workspaceId}
							readOnly={readOnly}
							epic={task.epic}
							inheritedId={task.parentEpicId}
							onChange={(epic) =>
								onChange(
									epic
										? { epicId: epic.id, optimisticEpic: epic }
										: { epicId: null },
								)
							}
						/>
					)}
					<ParentField
						project={project}
						workspaceId={workspaceId}
						readOnly={readOnly}
						parent={task.parent}
						excludeId={task.id}
						onChange={(parent) =>
							onChange(
								parent
									? { parentId: parent.id, optimisticParent: parent }
									: { parentId: null },
							)
						}
					/>
					{/* With cycles off a task left in a cycle still shows it, so it can be taken out. */}
					{project && (project.cyclesEnabled || task.cycleId !== null) ? (
						<div className={styles.property}>
							<CycleField
								project={project}
								value={task.cycleId}
								readOnly={readOnly}
								onChange={(cycleId) => onChange({ cycleId })}
							/>
						</div>
					) : null}
					{/* A guest does not see milestones: no field, and nothing asked of the server. */}
					{!isGuest ? (
						<div className={styles.property}>
							<MilestoneField
								workspaceId={workspaceId}
								value={task.milestoneId}
								readOnly={readOnly}
								onChange={(milestoneId) => onChange({ milestoneId })}
							/>
						</div>
					) : null}
					<div className={styles.property}>
						<EstimateField
							value={task.estimate}
							readOnly={readOnly}
							onChange={(estimate) => onChange({ estimate })}
						/>
					</div>
					<Property name="labels">
						<Field label={t("task.labels")} shortcut={keysOf("labels")}>
							<MultiPicker
								label={t("task.labels")}
								filterPlaceholder={t("task.labels.filter")}
								emptyText={t("task.labels.none")}
								disabled={readOnly}
								items={labels.map((l) => ({
									id: l.id,
									label: l.name,
									leading: (
										<span
											className={styles.labelDot}
											style={colorVars(l.color)}
											aria-hidden="true"
										/>
									),
								}))}
								selected={task.labelIds}
								max={MAX_LABELS}
								maxText={t("task.labels.limit", { max: MAX_LABELS })}
								onToggle={(id, on) =>
									onChange(
										on ? { addLabelIds: [id] } : { removeLabelIds: [id] },
									)
								}
							/>
						</Field>
					</Property>
					<CustomFieldsSection
						task={task}
						people={people}
						readOnly={readOnly}
						onChange={onChange}
					/>
				</div>
			) : null}
			{followSlot}
			<p className={styles.created}>
				{t("task.createdBy", {
					name: task.createdBy
						? nameOf(task.createdBy)
						: t("task.unknownPerson"),
					when: formatDate(task.createdAt, locale),
				})}
			</p>
		</div>
	);
}

/** Marks the control of one property, so a shortcut can find it. Draws nothing of its own. */
function Property({
	name,
	children,
}: {
	name: TaskProperty;
	children: ReactNode;
}) {
	return (
		<div data-property={name} className={styles.property}>
			{children}
		</div>
	);
}

/** Puts the person on the control of a property: pickers open; the dates open on the due date. */
function focusProperty(root: HTMLElement | null, property: TaskProperty) {
	const control = root?.querySelector<HTMLElement>(
		`[data-property="${property}"] button`,
	);
	if (!control) return;
	if (property === "assign" || property === "labels") control.click();
	else openControl(control);
}

/** On an epic: how many tasks it has, and the way to the list of them. */
function EpicTasks({ task }: { task: TaskDetailDTO }) {
	const t = useT();
	const { workspace } = useShell();
	const count = task.epicTaskCount;
	if (count === undefined) return null;
	const text =
		count === 1 ? t("task.epic.countOne") : t("task.epic.count", { count });
	if (count === 0 || !workspace)
		return <p className={styles.created}>{text}</p>;
	return (
		<Link
			className={styles.epicLink}
			to={`/w/${workspace.slug}/p/${task.project.key}/list?f=epic:${encodeURIComponent(task.id)}`}
		>
			{text}
		</Link>
	);
}
