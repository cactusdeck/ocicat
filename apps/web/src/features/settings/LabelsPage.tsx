import {
	type ColorName,
	CreateLabelInput,
	type LabelDTO,
} from "@cactusdeck/pulso-shared";
import { type FormEvent, useEffect, useState } from "react";
import {
	useCreateLabel,
	useDeleteLabel,
	useLabels,
	useUpdateLabel,
} from "../../api/labels";
import { useT } from "../../i18n";
import { Button, ColorPicker, Field, Input, useToast } from "../../ui";
import { ColorPopover } from "../common/ColorPopover";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { FormError } from "../common/FormError";
import { InlineName } from "../common/InlineName";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError, validate } from "../common/validation";
import styles from "../projects/settings/ProjectSettings.module.css";
import { useShell } from "../shell/ShellContext";

/** The workspace's labels: create, rename, recolour and delete. */
export default function LabelsPage() {
	const t = useT();
	const toast = useToast();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const labels = useLabels(workspace?.id);
	const create = useCreateLabel(ws);
	const update = useUpdateLabel(ws);
	const remove = useDeleteLabel(ws);
	const confirm = useTargetDialog<LabelDTO>();
	const [error, setError] = useState<string | null>(null);
	const [dialogError, setDialogError] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [color, setColor] = useState<ColorName>("gray");
	const [invalid, setInvalid] = useState<string | undefined>();
	useDocumentTitle(t("settings.nav.labels"), workspace?.name);
	useEffect(() => {
		if (!confirm.open) setDialogError(null);
	}, [confirm.open]);
	if (!workspace) return null;

	async function attempt(action: () => Promise<unknown>) {
		setError(null);
		try {
			await action();
		} catch (e) {
			setError(describeError(e).form ?? null);
			throw e;
		}
	}

	async function add(event: FormEvent) {
		event.preventDefault();
		setError(null);
		const result = validate(CreateLabelInput, { name, color }, ["name"]);
		if (!result.ok)
			return setInvalid(result.errors.name ?? t("validation.invalid"));
		setInvalid(undefined);
		try {
			await create.mutateAsync(result.data);
			setName("");
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	async function doDelete() {
		const label = confirm.item;
		if (!label) return;
		setDialogError(null);
		try {
			await remove.mutateAsync(label.id);
			toast.show({
				title: t("labels.deleted", { name: label.name }),
				tone: "success",
			});
			confirm.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? null);
		}
	}

	return (
		<section className={`${styles.card} ${styles.wide}`}>
			<SectionHeader
				title={t("labels.title")}
				description={t("labels.description")}
			/>
			<FormError message={error} />
			<form className={styles.stack} onSubmit={add} noValidate>
				<Field label={t("labels.name")} error={invalid}>
					<Input
						value={name}
						maxLength={40}
						autoComplete="off"
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<ColorPicker
					value={color}
					onChange={setColor}
					aria-label={t("labels.color")}
				/>
				<div className={styles.actions}>
					<Button type="submit" variant="primary" loading={create.isPending}>
						{t("labels.add")}
					</Button>
				</div>
			</form>
			{labels.isError ? (
				<ErrorState
					message={t("labels.loadError")}
					onRetry={() => labels.refetch()}
				/>
			) : labels.data && labels.data.length === 0 ? (
				<EmptyState
					title={t("labels.empty.title")}
					description={t("labels.empty.description")}
				/>
			) : (
				<ul className={styles.list} aria-busy={labels.isPending || undefined}>
					{labels.isPending ? (
						<li className={styles.row}>
							<Skeleton width="40%" height={20} />
						</li>
					) : (
						labels.data.map((label) => (
							<li key={label.id} className={styles.row}>
								<ColorPopover
									value={label.color}
									label={t("labels.colorOf", { name: label.name })}
									onChange={(next) =>
										attempt(() =>
											update.mutateAsync({ id: label.id, color: next }),
										).catch(() => {})
									}
								/>
								<div className={styles.grow}>
									<InlineName
										value={label.name}
										maxLength={40}
										label={t("labels.nameOf", { name: label.name })}
										onSave={(next) =>
											attempt(() =>
												update.mutateAsync({ id: label.id, name: next }),
											)
										}
									/>
								</div>
								<Button
									size="sm"
									variant="ghost"
									aria-label={t("labels.deleteOf", { name: label.name })}
									onClick={(e) =>
										confirm.openFor(label)({
											triggerRef: { current: e.currentTarget },
										})
									}
								>
									{t("labels.delete")}
								</Button>
							</li>
						))
					)}
				</ul>
			)}
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("labels.deleteTitle", { name: confirm.item?.name ?? "" })}
				description={t("labels.deleteHelp")}
				confirmLabel={t("labels.delete")}
				pending={remove.isPending}
				error={dialogError}
				onConfirm={doDelete}
			/>
		</section>
	);
}
