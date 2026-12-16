import {
	type ColorName,
	CreateCustomFieldInput,
	CUSTOM_FIELD_KINDS,
	type CustomFieldDTO,
	type CustomFieldKind,
	type CustomFieldOptionDTO,
} from "@ocicat/shared";
import { type FormEvent, useEffect, useState } from "react";
import {
	useCreateField,
	useCustomFields,
	useDeleteField,
	useFieldUsage,
	useMoveField,
	useUpdateField,
} from "../../../api/customFields";
import { type MessageKey, useT } from "../../../i18n";
import { Button, Field, Input, Select, useToast } from "../../../ui";
import { ArrowDownIcon, ArrowUpIcon } from "../../../ui/icons";
import { ColorPopover } from "../../common/ColorPopover";
import { ConfirmDialog } from "../../common/ConfirmDialog";
import { FormError } from "../../common/FormError";
import { InlineName } from "../../common/InlineName";
import { Notice } from "../../common/Notice";
import { SectionHeader } from "../../common/SectionHeader";
import { ErrorState } from "../../common/states";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { useTargetDialog } from "../../common/useTargetDialog";
import { describeError, validate } from "../../common/validation";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import { useProjectRights } from "../useProjectRights";
import styles from "./ProjectSettings.module.css";

const kindKey = (kind: CustomFieldKind): MessageKey =>
	`fields.kind.${kind}` as MessageKey;
const DEFAULT_OPTION_COLOR: ColorName = "gray";

interface OptionTarget {
	field: CustomFieldDTO;
	option: CustomFieldOptionDTO;
}

/** The custom fields of the project: add, rename, reorder, edit the options of a select, delete. */
export default function FieldsPage() {
	const t = useT();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const rights = useProjectRights(project);
	const fields = useCustomFields(project.id);
	const update = useUpdateField(project.id);
	const move = useMoveField(project.id);
	const removeField = useTargetDialog<CustomFieldDTO>();
	const removeOption = useTargetDialog<OptionTarget>();
	const toast = useToast();
	// Changing the fields is `project.manage`, as on the server.
	const readOnly = !rights.manage;
	const [error, setError] = useState<string | null>(null);
	/** The row and button that just moved a field: focus must not stay on a button that became disabled. */
	const [moved, setMoved] = useState<{ id: string; dir: "up" | "down" } | null>(
		null,
	);
	useDocumentTitle(
		`${t("projectSettings.fields")} · ${project.name}`,
		workspace?.name,
	);
	const list = fields.data ?? [];

	// biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the fields arrive, so the button is enabled by then
	useEffect(() => {
		if (!moved) return;
		const target = document.querySelector<HTMLButtonElement>(
			`[data-move="${moved.id}:${moved.dir}"]`,
		);
		if (target && !target.disabled) {
			target.focus();
			setMoved(null);
		}
	}, [moved, fields.data]);

	/** Runs a change and shows the server's message when it is refused. */
	async function attempt(action: () => Promise<unknown>) {
		setError(null);
		try {
			await action();
		} catch (e) {
			setError(describeError(e).form ?? null);
			throw e;
		}
	}
	const quiet = (action: () => Promise<unknown>) =>
		attempt(action).catch(() => {});

	function shift(field: CustomFieldDTO, direction: -1 | 1) {
		const at = list.findIndex((f) => f.id === field.id);
		const neighbour = list[at + direction];
		if (!neighbour) return;
		const afterFieldId =
			direction === 1 ? neighbour.id : (list[at + direction - 1]?.id ?? null);
		return quiet(async () => {
			await move.mutateAsync({ id: field.id, afterFieldId });
			const atEdge =
				direction === -1
					? at + direction === 0
					: at + direction === list.length - 1;
			const pressed = direction === -1 ? "up" : "down";
			setMoved({
				id: field.id,
				dir: atEdge ? (pressed === "up" ? "down" : "up") : pressed,
			});
			toast.show({
				title: t("fields.moved", {
					name: field.name,
					position: at + direction + 1,
					total: list.length,
				}),
				tone: "info",
			});
		});
	}

	let body: React.ReactNode;
	if (fields.isError) {
		body = (
			<ErrorState
				message={t("fields.loadError")}
				onRetry={() => fields.refetch()}
			/>
		);
	} else if (!fields.data) {
		body = null;
	} else if (list.length === 0) {
		body = <p className={styles.count}>{t("fields.empty")}</p>;
	} else {
		body = (
			<ul className={styles.list}>
				{list.map((field, index) => (
					<li key={field.id} className={styles.fieldItem}>
						<div className={styles.fieldRow}>
							<div className={styles.grow}>
								{readOnly ? (
									<span>{field.name}</span>
								) : (
									<InlineName
										value={field.name}
										maxLength={50}
										label={t("fields.nameOf", { name: field.name })}
										onSave={(name) =>
											attempt(() => update.mutateAsync({ id: field.id, name }))
										}
									/>
								)}
							</div>
							<span className={styles.count}>{t(kindKey(field.kind))}</span>
							{readOnly ? null : (
								<>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("fields.upOf", { name: field.name })}
										data-move={`${field.id}:up`}
										disabled={index === 0}
										title={t("fields.up")}
										onClick={() => shift(field, -1)}
									>
										<ArrowUpIcon />
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("fields.downOf", { name: field.name })}
										data-move={`${field.id}:down`}
										disabled={index === list.length - 1}
										title={t("fields.down")}
										onClick={() => shift(field, 1)}
									>
										<ArrowDownIcon />
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("fields.deleteOf", { name: field.name })}
										onClick={(e) =>
											removeField.openFor(field)({
												triggerRef: { current: e.currentTarget },
											})
										}
									>
										{t("fields.delete")}
									</Button>
								</>
							)}
						</div>
						{field.kind === "select" ? (
							<OptionsEditor
								field={field}
								readOnly={readOnly}
								onError={setError}
								attempt={attempt}
								quiet={quiet}
								onRemove={(option, trigger) =>
									removeOption.openFor({ field, option })({
										triggerRef: { current: trigger },
									})
								}
							/>
						) : null}
					</li>
				))}
			</ul>
		);
	}

	return (
		<div className={`${styles.card} ${styles.wide}`}>
			<SectionHeader
				title={t("projectSettings.fields")}
				description={t("fields.help")}
			/>
			{readOnly ? <Notice>{t("fields.readOnly")}</Notice> : null}
			<FormError message={error} />
			{body}
			{readOnly || !fields.data ? null : (
				<AddField projectId={project.id} onError={setError} />
			)}
			<DeleteFieldDialog control={removeField} projectId={project.id} />
			<RemoveOptionDialog control={removeOption} projectId={project.id} />
		</div>
	);
}

function OptionsEditor({
	field,
	readOnly,
	onError,
	attempt,
	quiet,
	onRemove,
}: {
	field: CustomFieldDTO;
	readOnly: boolean;
	onError(message: string | null): void;
	attempt(action: () => Promise<unknown>): Promise<void>;
	quiet(action: () => Promise<unknown>): Promise<void>;
	onRemove(option: CustomFieldOptionDTO, trigger: HTMLElement): void;
}) {
	const t = useT();
	const update = useUpdateField(field.projectId);
	const [name, setName] = useState("");
	const [invalid, setInvalid] = useState<string | undefined>();

	async function add(event: FormEvent) {
		event.preventDefault();
		onError(null);
		const text = name.trim();
		if (text === "" || text.length > 50)
			return setInvalid(
				text === "" ? t("validation.required") : t("validation.invalid"),
			);
		setInvalid(undefined);
		try {
			await update.mutateAsync({
				id: field.id,
				addOptions: [{ name: text, color: DEFAULT_OPTION_COLOR }],
			});
			setName("");
		} catch (e) {
			onError(describeError(e).form ?? null);
		}
	}

	return (
		<div className={styles.options}>
			<ul
				className={styles.optionList}
				aria-label={t("fields.optionsOf", { name: field.name })}
			>
				{field.options.map((option) => (
					<li key={option.id} className={styles.optionRow}>
						{readOnly ? (
							<>
								<ColorPopover
									value={option.color}
									label={t("fields.option.colorOf", { name: option.name })}
									onChange={() => {}}
								/>
								<span>{option.name}</span>
							</>
						) : (
							<>
								<ColorPopover
									value={option.color}
									label={t("fields.option.colorOf", { name: option.name })}
									onChange={(color) =>
										quiet(() =>
											update.mutateAsync({
												id: field.id,
												updateOptions: [{ id: option.id, color }],
											}),
										)
									}
								/>
								<div className={styles.grow}>
									<InlineName
										value={option.name}
										maxLength={50}
										label={t("fields.option.nameOf", { name: option.name })}
										onSave={(next) =>
											attempt(() =>
												update.mutateAsync({
													id: field.id,
													updateOptions: [{ id: option.id, name: next }],
												}),
											)
										}
									/>
								</div>
								<Button
									size="sm"
									variant="ghost"
									aria-label={t("fields.option.removeOf", {
										name: option.name,
									})}
									onClick={(e) => onRemove(option, e.currentTarget)}
								>
									{t("fields.option.remove")}
								</Button>
							</>
						)}
					</li>
				))}
			</ul>
			{readOnly ? null : (
				<form className={styles.addForm} onSubmit={add} noValidate>
					<Field
						label={t("fields.option.addIn", { name: field.name })}
						error={invalid}
					>
						<Input
							value={name}
							maxLength={50}
							autoComplete="off"
							placeholder={t("fields.option.placeholder")}
							onChange={(e) => setName(e.target.value)}
						/>
					</Field>
					<Button type="submit" loading={update.isPending}>
						{t("fields.option.add")}
					</Button>
				</form>
			)}
		</div>
	);
}

function AddField({
	projectId,
	onError,
}: {
	projectId: string;
	onError(message: string | null): void;
}) {
	const t = useT();
	const create = useCreateField(projectId);
	const [name, setName] = useState("");
	const [kind, setKind] = useState<CustomFieldKind>("text");
	const [invalid, setInvalid] = useState<string | undefined>();

	async function submit(event: FormEvent) {
		event.preventDefault();
		onError(null);
		const result = validate(CreateCustomFieldInput, { name, kind }, ["name"]);
		if (!result.ok)
			return setInvalid(result.errors.name ?? t("validation.invalid"));
		setInvalid(undefined);
		try {
			await create.mutateAsync(result.data);
			setName("");
		} catch (e) {
			onError(describeError(e).form ?? null);
		}
	}

	return (
		<form className={styles.addForm} onSubmit={submit} noValidate>
			<Field label={t("fields.add.name")} error={invalid}>
				<Input
					value={name}
					maxLength={50}
					autoComplete="off"
					placeholder={t("fields.add.placeholder")}
					onChange={(e) => setName(e.target.value)}
				/>
			</Field>
			<Field label={t("fields.add.kind")}>
				<Select
					value={kind}
					onValueChange={(next) => setKind(next as CustomFieldKind)}
					options={CUSTOM_FIELD_KINDS.map((k) => ({
						value: k,
						label: t(kindKey(k)),
					}))}
				/>
			</Field>
			<Button type="submit" loading={create.isPending}>
				{t("fields.add")}
			</Button>
		</form>
	);
}

function DeleteFieldDialog({
	control,
	projectId,
}: {
	control: ReturnType<typeof useTargetDialog<CustomFieldDTO>>;
	projectId: string;
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteField(projectId);
	const field = control.item;
	const usage = useFieldUsage(field?.id, undefined, control.open);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (control.open) setError(null);
	}, [control.open]);

	async function confirm() {
		if (!field) return;
		setError(null);
		try {
			await remove.mutateAsync(field.id);
			toast.show({
				title: t("fields.deleted", { name: field.name }),
				tone: "success",
			});
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("fields.deleteTitle", { name: field?.name ?? "" })}
			description={usageText(t, usage.data, "fields.deleteHelp")}
			confirmLabel={t("fields.delete")}
			onConfirm={confirm}
			pending={remove.isPending}
			error={error}
		/>
	);
}

function RemoveOptionDialog({
	control,
	projectId,
}: {
	control: ReturnType<typeof useTargetDialog<OptionTarget>>;
	projectId: string;
}) {
	const t = useT();
	const toast = useToast();
	const update = useUpdateField(projectId);
	const target = control.item;
	const usage = useFieldUsage(
		target?.field.id,
		target?.option.id,
		control.open,
	);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (control.open) setError(null);
	}, [control.open]);

	async function confirm() {
		if (!target) return;
		setError(null);
		try {
			await update.mutateAsync({
				id: target.field.id,
				removeOptionIds: [target.option.id],
			});
			toast.show({
				title: t("fields.option.removed", { name: target.option.name }),
				tone: "success",
			});
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("fields.option.removeTitle", {
				name: target?.option.name ?? "",
			})}
			description={usageText(t, usage.data, "fields.option.removeHelp")}
			confirmLabel={t("fields.option.remove")}
			onConfirm={confirm}
			pending={update.isPending}
			error={error}
		/>
	);
}

/** "3 tareas pierden el valor": the number comes from the server just before the dialog is answered. */
function usageText(
	t: ReturnType<typeof useT>,
	count: number | undefined,
	base: "fields.deleteHelp" | "fields.option.removeHelp",
): string {
	if (count === undefined) return t("fields.usage.loading");
	if (count === 0) return t(`${base}None` as MessageKey);
	return count === 1
		? t(`${base}One` as MessageKey)
		: t(base as MessageKey, { count });
}
