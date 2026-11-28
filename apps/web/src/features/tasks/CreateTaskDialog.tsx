import {
	type FieldValue,
	MAX_ASSIGNEES,
	MAX_LABELS,
	type Priority,
	type ProjectDetailDTO,
	TASK_TYPES,
	type TaskType,
	type TemplateDTO,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useCustomFields } from "../../api/customFields";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import { useCreateTask } from "../../api/tasks";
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
import { useFormErrors } from "../common/useFormErrors";
import { useShell } from "../shell/ShellContext";
import { CycleField } from "./CycleField";
import { FieldControl } from "./FieldControl";
import { MilestoneField } from "./MilestoneField";
import styles from "./Tasks.module.css";
import { TemplatePicker } from "./TemplatePicker";
import { TypeIcon } from "./TypeIcon";

const PRIORITIES = ["none", "urgent", "high", "medium", "low"] as const;
const MAX_TITLE = 200;
const FIELDS = ["title", "description", "statusId"] as const;
/** More custom fields than this wait behind "Más campos". */
const VISIBLE_FIELDS = 3;

/** What a template fills in; the form is "changed" when it differs from what it was last filled with. */
interface FormValues {
	title: string;
	description: string;
	priority: Priority;
	type: TaskType;
	assigneeIds: string[];
	labelIds: string[];
	estimate: number | null;
	fieldValues: Record<string, FieldValue>;
}
const blank = (): FormValues => ({
	title: "",
	description: "",
	priority: "none",
	type: "task",
	assigneeIds: [],
	labelIds: [],
	estimate: null,
	fieldValues: {},
});

/** The values as one comparable shape: empty field values and the order of ids do not count. */
function formValues(values: FormValues) {
	return {
		...values,
		assigneeIds: [...values.assigneeIds].sort(),
		labelIds: [...values.labelIds].sort(),
		fieldValues: Object.fromEntries(
			Object.entries(values.fieldValues)
				.filter(([, v]) => v !== null)
				.sort(([a], [b]) => (a < b ? -1 : 1)),
		),
	};
}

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
	const create = useCreateTask();
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace?.id);
	const form = useFormErrors(FIELDS);
	const titleInput = useRef<HTMLInputElement>(null);
	const statuses = [...project.statuses].sort((a, b) =>
		a.position < b.position ? -1 : 1,
	);
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [statusId, setStatusId] = useState(
		(statuses.find((s) => s.category === "unstarted") ?? statuses[0])?.id ?? "",
	);
	const [priority, setPriority] = useState<Priority>("none");
	const [type, setType] = useState<TaskType>("task");
	const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
	const [labelIds, setLabelIds] = useState<string[]>([]);
	const fieldsQuery = useCustomFields(project.id);
	const customFields = fieldsQuery.data ?? [];
	const [fieldValues, setFieldValues] = useState<Record<string, FieldValue>>(
		{},
	);
	const [moreFields, setMoreFields] = useState(false);
	/** Fields holding something typed that cannot be saved (a number out of range): the task waits. */
	const invalidFields = useRef(new Set<string>());
	const templates = useTemplates(project.id).data ?? [];
	const [template, setTemplate] = useState<TemplateDTO | null>(null);
	const [estimate, setEstimate] = useState<number | null>(null);
	/** Not part of a template: it is the person's to choose, and never counts as a change of the form. */
	const [cycleId, setCycleId] = useState<string | null>(null);
	const [milestoneId, setMilestoneId] = useState<string | null>(null);
	/** What the form held when it was last filled (blank or from a template): anything else is the person's. */
	const baseline = useRef(JSON.stringify(formValues(blank())));
	const [pending, setPending] = useState<"close" | "continue" | null>(null);

	const toggle =
		(set: (fn: (ids: string[]) => string[]) => void) =>
		(id: string, on: boolean) =>
			set((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));

	const dirty =
		JSON.stringify(
			formValues({
				title,
				description,
				priority,
				type,
				assigneeIds,
				labelIds,
				estimate,
				fieldValues,
			}),
		) !== baseline.current;

	/** Fills the form from `chosen` (blank when null); the person can change every value afterwards. */
	function applyTemplate(chosen: TemplateDTO | null) {
		const values = chosen
			? {
					title: chosen.body.title,
					description: chosen.body.description,
					priority: chosen.body.priority,
					type: chosen.body.type,
					assigneeIds: chosen.body.assigneeIds,
					labelIds: chosen.body.labelIds,
					estimate: chosen.body.estimate,
					fieldValues: chosen.body.fields as Record<string, FieldValue>,
				}
			: blank();
		setTemplate(chosen);
		setTitle(values.title);
		setDescription(values.description);
		setPriority(values.priority);
		setType(values.type);
		setAssigneeIds(values.assigneeIds);
		setLabelIds(values.labelIds);
		setEstimate(values.estimate);
		setFieldValues(values.fieldValues);
		baseline.current = JSON.stringify(formValues(values));
	}

	async function submit(mode: "close" | "continue") {
		if (pending) return;
		const clean = title.trim();
		if (clean === "") return form.fail({ title: t("validation.required") });
		if (clean.length > MAX_TITLE) {
			return form.fail({ title: t("validation.tooLong", { max: MAX_TITLE }) });
		}
		// The field already says what is wrong; sending without its value would lose it.
		if (invalidFields.current.size > 0) return;
		form.clear();
		// Only what the project still defines: a field or option deleted elsewhere (also one a
		// template filled in) would make the server refuse the whole task.
		const sent = Object.fromEntries(
			Object.entries(fieldValues).filter(([id, v]) => {
				if (v === null) return false;
				if (!fieldsQuery.data) return true;
				const def = fieldsQuery.data.find((f) => f.id === id);
				if (!def) return false;
				return def.kind !== "select" || def.options.some((o) => o.id === v);
			}),
		);
		setPending(mode);
		try {
			const task = await create.mutateAsync({
				projectId: project.id,
				title: clean,
				description,
				statusId,
				priority,
				type,
				assigneeIds,
				labelIds,
				...(estimate === null ? {} : { estimate }),
				...(cycleId === null ? {} : { cycleId }),
				...(milestoneId === null ? {} : { milestoneId }),
				...(Object.keys(sent).length > 0 ? { fields: sent } : {}),
				// The values travel explicitly; the template only adds its sub-tasks on the server.
				...(template ? { templateId: template.id } : {}),
			});
			toast.show({
				title: t("tasks.created", { ref: task.ref }),
				tone: "success",
				action: {
					label: t("tasks.open"),
					onSelect: () => navigate(`/w/${workspace?.slug}/t/${task.ref}`),
				},
			});
			if (mode === "close") return onClose();
			// The next task starts from what the form shows. A template only adds its sub-tasks, so
			// it is let go: the picker says so, and the next task does not get the same sub-tasks.
			setTitle("");
			setTemplate(null);
			titleInput.current?.focus();
		} catch (error) {
			form.failFrom(error);
		} finally {
			setPending(null);
		}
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
					selected={template}
					dirty={dirty}
					onApply={applyTemplate}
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
					value={title}
					onChange={(e) => setTitle(e.target.value)}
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
					value={description}
					onChange={(e) => setDescription(e.target.value)}
				/>
			</Field>
			<div className={styles.formRow}>
				<Field
					label={t("tasks.dialog.status")}
					error={form.fieldErrors.statusId}
				>
					<Select
						value={statusId}
						onValueChange={setStatusId}
						options={statuses.map((s) => ({ value: s.id, label: s.name }))}
					/>
				</Field>
				<Field label={t("tasks.dialog.priority")}>
					<Select
						value={priority}
						onValueChange={(value) => setPriority(value as Priority)}
						options={PRIORITIES.map((p) => ({
							value: p,
							label: t(`priority.${p}` satisfies MessageKey),
						}))}
					/>
				</Field>
			</div>
			<Field label={t("tasks.dialog.type")}>
				<Select
					value={type}
					onValueChange={(value) => setType(value as TaskType)}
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
					selected={assigneeIds}
					onToggle={toggle(setAssigneeIds)}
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
					selected={labelIds}
					onToggle={toggle(setLabelIds)}
					max={MAX_LABELS}
					maxText={t("task.labels.limit", { max: MAX_LABELS })}
				/>
			</Field>
			{project.cyclesEnabled ? (
				<CycleField
					project={project}
					value={cycleId}
					readOnly={false}
					onChange={setCycleId}
				/>
			) : null}
			{/* Milestones are the workspace's: a guest does not see them. */}
			{isGuest || !workspace ? null : (
				<MilestoneField
					workspaceId={workspace.id}
					value={milestoneId}
					readOnly={false}
					onChange={setMilestoneId}
				/>
			)}
			{customFields.length > 0 ? (
				<div className={styles.customFields}>
					{customFields.map((field, i) =>
						i < VISIBLE_FIELDS || moreFields ? (
							<FieldControl
								key={field.id}
								field={field}
								value={fieldValues[field.id]}
								people={people.data ?? []}
								disabled={false}
								submitOnEnter
								onValidity={(valid) => {
									if (valid) invalidFields.current.delete(field.id);
									else invalidFields.current.add(field.id);
								}}
								onCommit={(value) =>
									setFieldValues((all) => ({ ...all, [field.id]: value }))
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
