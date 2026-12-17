import type { StatusDTO } from "@ocicat/shared";
import { useEffect, useState } from "react";
import { useDeleteStatus } from "../../../api/projects";
import { useT } from "../../../i18n";
import { Button, Dialog, Field, Select, useToast } from "../../../ui";
import { FormError } from "../../common/FormError";
import type { useTargetDialog } from "../../common/useTargetDialog";
import { describeError } from "../../common/validation";
import { statusOptions } from "../../tasks/selectOptions";
import styles from "./DeleteStatusDialog.module.css";

/**
 * Deleting a status: the person picks the status that receives its tasks (another of the same
 * category first). The server refuses to delete the last status of a category, and says so here.
 */
export function DeleteStatusDialog({
	control,
	projectId,
	statuses,
}: {
	control: ReturnType<typeof useTargetDialog<StatusDTO>>;
	projectId: string;
	statuses: readonly StatusDTO[];
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteStatus(projectId);
	const status = control.item;
	const options = statuses.filter((s) => s.id !== status?.id);
	// Another status of the same category first, otherwise the first one there is.
	const preferred =
		options.find((s) => s.category === status?.category) ?? options[0];
	const [replacement, setReplacement] = useState("");
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (control.open) {
			setReplacement(preferred?.id ?? "");
			setError(null);
		}
	}, [control.open, preferred?.id]);

	async function confirm() {
		if (!status || !replacement) return;
		setError(null);
		try {
			await remove.mutateAsync({ id: status.id, replacementId: replacement });
			toast.show({
				title: t("statuses.deleted", { name: status.name }),
				tone: "success",
			});
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<Dialog
			{...control.dialogProps}
			title={t("statuses.deleteTitle", { name: status?.name ?? "" })}
			description={t("statuses.deleteHelp", { count: status?.taskCount ?? 0 })}
			footer={
				<>
					<Button onClick={control.close}>{t("common.cancel")}</Button>
					<Button variant="danger" loading={remove.isPending} onClick={confirm}>
						{t("statuses.delete")}
					</Button>
				</>
			}
		>
			<div className={styles.body}>
				<FormError message={error} />
				<Field label={t("statuses.replacement")}>
					<Select
						value={replacement}
						onValueChange={setReplacement}
						options={statusOptions(options)}
					/>
				</Field>
			</div>
		</Dialog>
	);
}
