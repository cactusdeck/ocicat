import {
	type FieldValue,
	MAX_ASSIGNEES,
	MAX_LABELS,
	type Priority,
	type ProjectDetailDTO,
	TASK_TYPES,
	type TaskType,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useCustomFields } from "../../api/customFields";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import { useCreateTask } from "../../api/tasks";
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
import { FieldControl } from "./FieldControl";
import styles from "./Tasks.module.css";
import { TypeIcon } from "./TypeIcon";

const PRIORITIES = ["none", "urgent", "high", "medium", "low"] as const;
const MAX_TITLE = 200;
const FIELDS = ["title", "description", "statusId"] as const;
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
	const { workspace } = useShell();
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
	const customFields = useCustomFields(project.id).data ?? [];
	const [fieldValues, setFieldValues] = useState<Record<string, FieldValue>>(
		{},
	);
	const [moreFields, setMoreFields] = useState(false);
	const [pending, setPending] = useState<"close" | "continue" | null>(null);

	const toggle =
		(set: (fn: (ids: string[]) => string[]) => void) =>
		(id: string, on: boolean) =>
			set((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));

	async function submit(mode: "close" | "continue") {
		if (pending) return;
		const clean = title.trim();
		if (clean === "") return form.fail({ title: t("validation.required") });
		if (clean.length > MAX_TITLE) {
			return form.fail({ title: t("validation.tooLong", { max: MAX_TITLE }) });
		}
		form.clear();
		const sent = Object.fromEntries(
			Object.entries(fieldValues).filter(([, v]) => v !== null),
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
				...(Object.keys(sent).length > 0 ? { fields: sent } : {}),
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
			setTitle("");
			setFieldValues({});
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
