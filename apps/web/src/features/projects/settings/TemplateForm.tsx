import {
	type FieldValue,
	MAX_ASSIGNEES,
	MAX_LABELS,
	MAX_TEMPLATE_SUBTASKS,
	type Priority,
	type ProjectDetailDTO,
	TASK_TYPES,
	type TaskType,
	type TemplateBody,
	type TemplateDTO,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useCustomFields } from "../../../api/customFields";
import { useLabels } from "../../../api/labels";
import { useProjectPeople } from "../../../api/projects";
import { useCreateTemplate, useUpdateTemplate } from "../../../api/templates";
import { type MessageKey, useT } from "../../../i18n";
import {
	Avatar,
	Button,
	colorVars,
	Field,
	Input,
	MultiPicker,
	Select,
	Textarea,
} from "../../../ui";
import { FormError } from "../../common/FormError";
import { useFormErrors } from "../../common/useFormErrors";
import { useShell } from "../../shell/ShellContext";
import { DroppedNotice } from "../../tasks/DroppedNotice";
import { FieldControl } from "../../tasks/FieldControl";
import taskStyles from "../../tasks/Tasks.module.css";
import { TypeIcon } from "../../tasks/TypeIcon";
import styles from "./ProjectSettings.module.css";

const PRIORITIES = ["none", "urgent", "high", "medium", "low"] as const;
const MAX_TITLE = 200;
const MAX_NAME = 50;
const MAX_ESTIMATE = 100;
const FIELDS = ["name", "title", "description"] as const;

/**
 * The form of a template: the same values as the create-task dialog (without a status), a name,
 * and the titles of the sub-tasks every task made from it gets. `template` undefined = a new one.
 */
export function TemplateForm({
	project,
	template,
	onClose,
}: {
	project: ProjectDetailDTO;
	template?: TemplateDTO | undefined;
	onClose(): void;
}) {
	const t = useT();
	const { workspace } = useShell();
	const create = useCreateTemplate(project.id);
	const update = useUpdateTemplate(project.id);
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace?.id);
	const fieldsQuery = useCustomFields(project.id);
	const customFields = fieldsQuery.data ?? [];
	const form = useFormErrors(FIELDS);
	const start = template?.body;
	const [name, setName] = useState(template?.name ?? "");
	const [title, setTitle] = useState(start?.title ?? "");
	const [description, setDescription] = useState(start?.description ?? "");
	const [priority, setPriority] = useState<Priority>(start?.priority ?? "none");
	const [type, setType] = useState<TaskType>(start?.type ?? "task");
	const [assigneeIds, setAssigneeIds] = useState<string[]>(
		start?.assigneeIds ?? [],
	);
	const [labelIds, setLabelIds] = useState<string[]>(start?.labelIds ?? []);
	const [estimate, setEstimate] = useState(
		start?.estimate == null ? "" : String(start.estimate),
	);
	const [fieldValues, setFieldValues] = useState<Record<string, FieldValue>>(
		start?.fields ?? {},
	);
	const [subtasks, setSubtasks] = useState<string[]>(start?.subtasks ?? []);
	const [newSubtask, setNewSubtask] = useState("");
	const [pending, setPending] = useState(false);

	const toggle =
		(set: (fn: (ids: string[]) => string[]) => void) =>
		(id: string, on: boolean) =>
			set((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));
	const assignable = (people.data ?? []).filter(
		(p) =>
			(p.hasAccess && p.role !== "guest" && !p.disabled) ||
			assigneeIds.includes(p.id),
	);

	function addSubtask() {
		const clean = newSubtask.trim();
		if (clean === "" || subtasks.length >= MAX_TEMPLATE_SUBTASKS) return;
		setSubtasks((all) => [...all, clean.slice(0, MAX_TITLE)]);
		setNewSubtask("");
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		const cleanName = name.trim();
		if (cleanName === "") return form.fail({ name: t("validation.required") });
		if (cleanName.length > MAX_NAME)
			return form.fail({ name: t("validation.tooLong", { max: MAX_NAME }) });
		if (title.length > MAX_TITLE)
			return form.fail({ title: t("validation.tooLong", { max: MAX_TITLE }) });
		const estimateText = estimate.trim();
		const estimateValue = estimateText === "" ? null : Number(estimateText);
		if (
			estimateValue !== null &&
			(!Number.isInteger(estimateValue) ||
				estimateValue < 0 ||
				estimateValue > MAX_ESTIMATE)
		)
			return form.fail({
				estimate: t("task.estimate.invalid", { max: MAX_ESTIMATE }),
			});
		form.clear();
		const body: TemplateBody = {
			type,
			title,
			description,
			priority,
			labelIds,
			assigneeIds,
			estimate: estimateValue,
			// Until the field list is known nothing can be told dead: the values are kept as they are.
			fields: Object.fromEntries(
				Object.entries(fieldValues).filter(
					([id, v]) =>
						v !== null &&
						(fieldsQuery.data === undefined ||
							fieldsQuery.data.some((f) => f.id === id)),
				),
			) as TemplateBody["fields"],
			subtasks,
		};
		setPending(true);
		try {
			if (template)
				await update.mutateAsync({ id: template.id, name: cleanName, body });
			else await create.mutateAsync({ name: cleanName, body });
			onClose();
		} catch (error) {
			form.failFrom(error);
		} finally {
			setPending(false);
		}
	}

	return (
		<form
			ref={form.formRef}
			className={taskStyles.form}
			onSubmit={submit}
			noValidate
		>
			<FormError message={form.formError} />
			{template ? (
				<DroppedNotice projectId={project.id} dropped={template.dropped} />
			) : null}
			<Field
				label={t("templates.form.name")}
				error={form.fieldErrors.name}
				required
			>
				<Input
					name="name"
					value={name}
					maxLength={MAX_NAME}
					onChange={(e) => setName(e.target.value)}
					autoComplete="off"
					autoFocus
				/>
			</Field>
			<Field label={t("tasks.dialog.title")} error={form.fieldErrors.title}>
				<Input
					name="title"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
					autoComplete="off"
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
			<div className={taskStyles.formRow}>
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
			</div>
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
								className={taskStyles.labelDot}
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
			<Field
				label={t("templates.form.estimate")}
				error={form.fieldErrors.estimate}
			>
				<Input
					type="number"
					min={0}
					max={MAX_ESTIMATE}
					value={estimate}
					onChange={(e) => setEstimate(e.target.value)}
				/>
			</Field>
			{customFields.length > 0 ? (
				<div className={taskStyles.customFields}>
					{customFields.map((field) => (
						<FieldControl
							key={field.id}
							field={field}
							value={fieldValues[field.id]}
							people={people.data ?? []}
							disabled={false}
							submitOnEnter
							onCommit={(value) =>
								setFieldValues((all) => ({ ...all, [field.id]: value }))
							}
						/>
					))}
				</div>
			) : null}
			<fieldset className={styles.fieldset}>
				<legend className={styles.legend}>
					{t("templates.form.subtasks")}
				</legend>
				{subtasks.length > 0 ? (
					<ul className={styles.list}>
						{subtasks.map((subtask, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: titles may repeat; the list only grows at the end or loses one row
							<li key={`${index}:${subtask}`} className={styles.row}>
								<span className={styles.grow}>{subtask}</span>
								<Button
									size="sm"
									variant="ghost"
									aria-label={t("templates.form.subtaskRemoveOf", {
										title: subtask,
									})}
									onClick={() =>
										setSubtasks((all) => all.filter((_, i) => i !== index))
									}
								>
									{t("fields.option.remove")}
								</Button>
							</li>
						))}
					</ul>
				) : null}
				{subtasks.length >= MAX_TEMPLATE_SUBTASKS ? (
					<p className={styles.help}>
						{t("templates.form.subtaskLimit", { max: MAX_TEMPLATE_SUBTASKS })}
					</p>
				) : (
					<div className={styles.addForm}>
						<Field label={t("templates.form.subtaskNew")}>
							<Input
								value={newSubtask}
								maxLength={MAX_TITLE}
								autoComplete="off"
								onChange={(e) => setNewSubtask(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										e.preventDefault();
										addSubtask();
									}
								}}
							/>
						</Field>
						<Button onClick={addSubtask}>
							{t("templates.form.subtaskAdd")}
						</Button>
					</div>
				)}
			</fieldset>
			<div className={taskStyles.actions}>
				<Button type="submit" variant="primary" loading={pending}>
					{t("templates.form.save")}
				</Button>
			</div>
		</form>
	);
}
