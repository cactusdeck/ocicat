import {
	type CustomFieldDTO,
	type LabelDTO,
	MAX_ASSIGNEES,
	MAX_LABELS,
	type PersonDTO,
	type Priority,
	type ProjectDetailDTO,
	TASK_TYPES,
	type TaskRefDTO,
	type TaskType,
} from "@ocicat/shared";
import { type ReactNode, useId } from "react";
import { type MessageKey, useT } from "../../i18n";
import { Avatar, colorVars, Field, MultiPicker, Select } from "../../ui";
import { AlertIcon, ChevronDownIcon, StarIcon } from "../../ui/icons";
import { useShell } from "../shell/ShellContext";
import { CycleField } from "./CycleField";
import { DatesField } from "./DatesField";
import { EpicField } from "./EpicField";
import { EstimateField } from "./EstimateField";
import { FieldControl } from "./FieldControl";
import { MilestoneField } from "./MilestoneField";
import { useMoreDetailsOpen } from "./moreDetails";
import { ParentField } from "./ParentField";
import { priorityOptions, statusOptions } from "./selectOptions";
import styles from "./TaskDetail.module.css";
import { TypeIcon } from "./TypeIcon";
import type { DraftValues, TaskDraftState } from "./useTaskDraft";

/** The epic and the parent picked so far, to show them as chips (the draft keeps only their ids). */
export interface DraftChips {
	epic: TaskRefDTO | null;
	parent: TaskRefDTO | null;
}

/**
 * The column of a task being created: the same properties, in the same places, as the column of a
 * task (`TaskProperties`): status, priority, assignees (★ main) and dates in view, the rest under
 * «Más detalles», open or closed as the person last left it. Nothing is saved until «Crear tarea».
 */
export function DraftProperties({
	project,
	values,
	set,
	chips,
	onChips,
	people,
	labels,
	customFields,
	invalidFields,
	workspaceId,
	datesError,
}: {
	project: ProjectDetailDTO;
	values: DraftValues;
	set: TaskDraftState["set"];
	chips: DraftChips;
	onChips(chips: DraftChips): void;
	people: PersonDTO[];
	labels: LabelDTO[];
	customFields: CustomFieldDTO[];
	invalidFields: Set<string>;
	workspaceId: string;
	/** Why the dates cannot be sent (a due date before the start). */
	datesError?: string | undefined;
}) {
	const t = useT();
	// The workspace role, for the workspace's milestones only.
	const { isGuest } = useShell();
	const moreId = useId();
	const datesErrorId = useId();
	const [moreOpen, setMoreOpen] = useMoreDetailsOpen();
	const statuses = [...project.statuses].sort((a, b) =>
		a.position < b.position ? -1 : 1,
	);
	const assignable = people.filter(
		(p) => p.hasAccess && p.role !== "guest" && !p.disabled,
	);
	const nameOf = (id: string) =>
		people.find((p) => p.id === id)?.name ?? t("task.unknownPerson");
	const toggle =
		(key: "assigneeIds" | "labelIds") => (id: string, on: boolean) =>
			set((old) => ({
				[key]: on ? [...old[key], id] : old[key].filter((x) => x !== id),
			}));

	return (
		<div className={styles.props} data-more={moreOpen ? "open" : "closed"}>
			<div className={styles.primary}>
				<Property name="status">
					<Field label={t("tasks.dialog.status")}>
						<Select
							value={values.statusId}
							onValueChange={(statusId) => set({ statusId })}
							options={statusOptions(statuses)}
						/>
					</Field>
				</Property>
				<Property name="priority">
					<Field label={t("tasks.dialog.priority")}>
						<Select
							value={values.priority}
							onValueChange={(priority) =>
								set({ priority: priority as Priority })
							}
							options={priorityOptions(t)}
						/>
					</Field>
				</Property>
				<Property name="assign">
					<Field label={t("tasks.dialog.assignees")}>
						<MultiPicker
							label={t("tasks.dialog.assignees")}
							filterPlaceholder={t("tasks.dialog.assigneesFilter")}
							emptyText={t("tasks.dialog.noPeople")}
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
							selected={values.assigneeIds}
							onToggle={toggle("assigneeIds")}
							max={MAX_ASSIGNEES}
							maxText={t("task.assignees.limit", { max: MAX_ASSIGNEES })}
						/>
					</Field>
				</Property>
				{values.assigneeIds.length > 0 ? (
					<ul className={styles.assignees}>
						{values.assigneeIds.map((id) => {
							const person = people.find((p) => p.id === id);
							const main = values.primaryAssigneeId === id;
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
										onClick={() => set({ primaryAssigneeId: main ? null : id })}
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
						start={values.startDate}
						due={values.dueDate}
						readOnly={false}
						shortcut={false}
						onChange={(patch) => set(patch)}
					/>
					{datesError ? (
						<p id={datesErrorId} role="alert" className={styles.propError}>
							<AlertIcon size={14} />
							{datesError}
						</p>
					) : null}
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
						<Field label={t("tasks.dialog.type")}>
							<Select
								value={values.type}
								onValueChange={(type) => set({ type: type as TaskType })}
								options={TASK_TYPES.map((type) => ({
									value: type,
									label: t(`task.type.${type}` satisfies MessageKey),
									icon: <TypeIcon type={type} />,
								}))}
							/>
						</Field>
					</Property>
					{/* An epic has no epic of its own. */}
					{values.type === "epic" ? null : (
						<EpicField
							projectId={project.id}
							project={project}
							workspaceId={workspaceId}
							readOnly={false}
							epic={values.epicId === null ? null : chips.epic}
							onChange={(epic) => {
								set({ epicId: epic?.id ?? null });
								onChips({ ...chips, epic });
							}}
						/>
					)}
					<ParentField
						project={project}
						workspaceId={workspaceId}
						readOnly={false}
						parent={chips.parent}
						onChange={(parent) => {
							set({ parentId: parent?.id ?? null });
							onChips({ ...chips, parent });
						}}
					/>
					{project.cyclesEnabled ? (
						<div className={styles.property}>
							<CycleField
								project={project}
								value={values.cycleId}
								readOnly={false}
								onChange={(cycleId) => set({ cycleId })}
							/>
						</div>
					) : null}
					{/* Milestones are the workspace's: a guest does not see them. */}
					{isGuest ? null : (
						<div className={styles.property}>
							<MilestoneField
								workspaceId={workspaceId}
								value={values.milestoneId}
								readOnly={false}
								onChange={(milestoneId) => set({ milestoneId })}
							/>
						</div>
					)}
					<div className={styles.property}>
						<EstimateField
							value={values.estimate}
							readOnly={false}
							onChange={(estimate) => set({ estimate })}
						/>
					</div>
					<Property name="labels">
						<Field label={t("tasks.dialog.labels")}>
							<MultiPicker
								label={t("tasks.dialog.labels")}
								filterPlaceholder={t("tasks.dialog.labelsFilter")}
								emptyText={t("tasks.dialog.noLabels")}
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
								selected={values.labelIds}
								onToggle={toggle("labelIds")}
								max={MAX_LABELS}
								maxText={t("task.labels.limit", { max: MAX_LABELS })}
							/>
						</Field>
					</Property>
					{customFields.map((field) => (
						<div key={field.id} className={styles.property}>
							<FieldControl
								field={field}
								value={values.fieldValues[field.id]}
								people={people}
								disabled={false}
								submitOnEnter
								onValidity={(valid) => {
									if (valid) invalidFields.delete(field.id);
									else invalidFields.add(field.id);
								}}
								onCommit={(value) =>
									set((old) => ({
										fieldValues: { ...old.fieldValues, [field.id]: value },
									}))
								}
							/>
						</div>
					))}
				</div>
			) : null}
		</div>
	);
}

/** Marks the control of one property (the same marks as a task's column). Draws nothing of its own. */
function Property({ name, children }: { name: string; children: ReactNode }) {
	return (
		<div data-property={name} className={styles.property}>
			{children}
		</div>
	);
}
