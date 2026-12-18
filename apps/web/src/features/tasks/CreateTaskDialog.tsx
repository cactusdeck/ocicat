import {
	MAX_ASSIGNEES,
	MAX_LABELS,
	type Priority,
	type ProjectDetailDTO,
	TASK_TYPES,
	type TaskType,
} from "@ocicat/shared";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useCustomFields } from "../../api/customFields";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import { useTemplates } from "../../api/templates";
import { type MessageKey, useT } from "../../i18n";
import {
	Avatar,
	Button,
	colorVars,
	Dialog,
	Field,
	Input,
	MultiPicker,
	Select,
	Textarea,
	useToast,
} from "../../ui";
import { FormError } from "../common/FormError";
import { useShell } from "../shell/ShellContext";
import { CycleField } from "./CycleField";
import { FieldControl } from "./FieldControl";
import { MilestoneField } from "./MilestoneField";
import { priorityOptions, statusOptions } from "./selectOptions";
import styles from "./Tasks.module.css";
import { TemplatePicker } from "./TemplatePicker";
import { TypeIcon } from "./TypeIcon";
import { useTaskDraft } from "./useTaskDraft";

/** More custom fields than this wait behind "Más campos". */
const VISIBLE_FIELDS = 3;

/** A task is started with a title and little else; everything has a default the list can change later. */
export function CreateTaskDialog({
	open,
	onOpenChange,
	project,
	returnFocusTo,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	project: ProjectDetailDTO;
	/** Where focus goes on close when the opener is gone (the shortcut's project picker). */
	returnFocusTo?: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			title={t("tasks.new")}
			{...(returnFocusTo ? { returnFocusTo } : {})}
		>
			{/* Inside the dialog, so every opening starts from a clean form. */}
			<CreateTaskForm project={project} onClose={() => onOpenChange(false)} />
		</Dialog>
	);
}

function CreateTaskForm({
	project,
	onClose,
}: {
	project: ProjectDetailDTO;
	onClose(): void;
}) {
	const t = useT();
	const toast = useToast();
	const navigate = useNavigate();
	// The workspace role, for the workspace's milestones only.
	const { workspace, isGuest } = useShell();
	const draft = useTaskDraft(project);
	const { values, set, errors: form } = draft;
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace?.id);
	const titleInput = useRef<HTMLInputElement>(null);
	const statuses = [...project.statuses].sort((a, b) =>
		a.position < b.position ? -1 : 1,
	);
	const customFields = useCustomFields(project.id).data ?? [];
	const [moreFields, setMoreFields] = useState(false);
	const templates = useTemplates(project.id).data ?? [];
	const [pending, setPending] = useState<"close" | "continue" | null>(null);

	const toggle =
		(key: "assigneeIds" | "labelIds") => (id: string, on: boolean) =>
			set((old) => ({
				[key]: on ? [...old[key], id] : old[key].filter((x) => x !== id),
			}));

	async function submit(mode: "close" | "continue") {
		if (pending) return;
		setPending(mode);
		const task = await draft.submit();
		setPending(null);
		if (!task) return;
		toast.show({
			title: t("tasks.created", { ref: task.ref }),
			tone: "success",
			action: {
				label: t("tasks.open"),
				onSelect: () => navigate(`/w/${workspace?.slug}/t/${task.ref}`),
			},
		});
		if (mode === "close") return onClose();
		draft.resetForAnother();
		titleInput.current?.focus();
	}

	function onSubmit(event: FormEvent) {
		event.preventDefault();
		void submit("close");
	}

	const assignable = (people.data ?? []).filter(
		(p) => p.hasAccess && p.role !== "guest" && !p.disabled,
	);
	return (
		<form
			ref={form.formRef}
			className={styles.form}
			onSubmit={onSubmit}
			noValidate
		>
			<FormError message={form.formError} />
			{templates.length > 0 ? (
				<TemplatePicker
					projectId={project.id}
					templates={templates}
					selected={draft.template}
					dirty={draft.dirty}
					onApply={draft.applyTemplate}
				/>
			) : null}
			<Field
				label={t("tasks.dialog.title")}
				error={form.fieldErrors.title}
				required
			>
				<Input
					ref={titleInput}
					name="title"
					value={values.title}
					onChange={(e) => set({ title: e.target.value })}
					autoComplete="off"
					autoFocus
					// While a task is being created the title cannot change, so "Crear y seguir" never erases typing.
					readOnly={pending !== null}
				/>
			</Field>
			<Field
				label={t("tasks.dialog.description")}
				error={form.fieldErrors.description}
			>
				<Textarea
					name="description"
					rows={4}
					value={values.description}
					onChange={(e) => set({ description: e.target.value })}
				/>
			</Field>
			<div className={styles.formRow}>
				<Field
					label={t("tasks.dialog.status")}
					error={form.fieldErrors.statusId}
				>
					<Select
						value={values.statusId}
						onValueChange={(statusId) => set({ statusId })}
						options={statusOptions(statuses)}
					/>
				</Field>
				<Field label={t("tasks.dialog.priority")}>
					<Select
						value={values.priority}
						onValueChange={(value) => set({ priority: value as Priority })}
						options={priorityOptions(t)}
					/>
				</Field>
			</div>
			<Field label={t("tasks.dialog.type")}>
				<Select
					value={values.type}
					onValueChange={(value) => set({ type: value as TaskType })}
					options={TASK_TYPES.map((value) => ({
						value,
						label: t(`task.type.${value}` satisfies MessageKey),
						icon: <TypeIcon type={value} />,
					}))}
				/>
			</Field>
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
			<Field label={t("tasks.dialog.labels")}>
				<MultiPicker
					label={t("tasks.dialog.labels")}
					filterPlaceholder={t("tasks.dialog.labelsFilter")}
					emptyText={t("tasks.dialog.noLabels")}
					items={(labels.data ?? []).map((l) => ({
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
			{project.cyclesEnabled ? (
				<CycleField
					project={project}
					value={values.cycleId}
					readOnly={false}
					onChange={(cycleId) => set({ cycleId })}
				/>
			) : null}
			{/* Milestones are the workspace's: a guest does not see them. */}
			{isGuest || !workspace ? null : (
				<MilestoneField
					workspaceId={workspace.id}
					value={values.milestoneId}
					readOnly={false}
					onChange={(milestoneId) => set({ milestoneId })}
				/>
			)}
			{customFields.length > 0 ? (
				<div className={styles.customFields}>
					{customFields.map((field, i) =>
						i < VISIBLE_FIELDS || moreFields ? (
							<FieldControl
								key={field.id}
								field={field}
								value={values.fieldValues[field.id]}
								people={people.data ?? []}
								disabled={false}
								submitOnEnter
								onValidity={(valid) => {
									if (valid) draft.invalidFields.delete(field.id);
									else draft.invalidFields.add(field.id);
								}}
								onCommit={(value) =>
									set((old) => ({
										fieldValues: { ...old.fieldValues, [field.id]: value },
									}))
								}
							/>
						) : null,
					)}
					{customFields.length > VISIBLE_FIELDS ? (
						<Button
							size="sm"
							variant="ghost"
							aria-expanded={moreFields}
							onClick={() => setMoreFields((open) => !open)}
						>
							{moreFields
								? t("tasks.dialog.fewerFields")
								: t("tasks.dialog.moreFields", {
										count: customFields.length - VISIBLE_FIELDS,
									})}
						</Button>
					) : null}
				</div>
			) : null}
			<div className={styles.actions}>
				<Button
					loading={pending === "continue"}
					disabled={pending !== null}
					onClick={() => {
						void submit("continue");
					}}
				>
					{t("tasks.dialog.createAndContinue")}
				</Button>
				<Button
					type="submit"
					variant="primary"
					loading={pending === "close"}
					disabled={pending !== null}
				>
					{t("tasks.dialog.create")}
				</Button>
			</div>
		</form>
	);
}
