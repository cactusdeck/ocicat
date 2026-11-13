import type {
	AttachmentDTO,
	PersonDTO,
	TaskDetailDTO,
} from "@cactusdeck/pulso-shared";
import { useRef, useState } from "react";
import { useDeleteAttachment, useUploadAttachment } from "../../api/tasks";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { CloseIcon, PlusIcon } from "../../ui/icons";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { formatDate } from "../common/dates";
import { useTargetDialog } from "../common/useTargetDialog";
import { MAX_UPLOAD_BYTES } from "./DescriptionEditor";
import styles from "./TaskDetail.module.css";

export function formatBytes(bytes: number, locale: string): string {
	const units = ["B", "KB", "MB", "GB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	const shown = new Intl.NumberFormat(locale, {
		maximumFractionDigits: unit === 0 ? 0 : 1,
	}).format(value);
	return `${shown} ${units[unit]}`;
}

export function AttachmentsSection({
	task,
	people,
	readOnly,
}: {
	task: TaskDetailDTO;
	people: ReadonlyMap<string, PersonDTO>;
	readOnly: boolean;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const upload = useUploadAttachment(task.id);
	const remove = useDeleteAttachment(task.id);
	const confirm = useTargetDialog<AttachmentDTO>();
	const picker = useRef<HTMLInputElement>(null);
	const section = useRef<HTMLElement>(null);
	const uploadButton = useRef<HTMLButtonElement>(null);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function onFiles(files: FileList | null) {
		if (!files || files.length === 0) return;
		setUploading(true);
		for (const file of [...files]) {
			if (file.size > MAX_UPLOAD_BYTES) {
				toast.show({
					title: t("task.upload.tooBig", { name: file.name }),
					tone: "error",
				});
				continue;
			}
			try {
				await upload.mutateAsync({ file, name: file.name });
			} catch (e) {
				toast.show({
					title: e instanceof Error ? e.message : t("errors.generic"),
					tone: "error",
				});
			}
		}
		setUploading(false);
		if (picker.current) picker.current.value = "";
	}

	/** The control that takes the focus once `id` is gone: the next file's remove button, else the previous, else upload. */
	function focusTargetAfter(id: string): HTMLElement | null {
		const buttons = [
			...(section.current?.querySelectorAll<HTMLElement>(
				"[data-remove-attachment]",
			) ?? []),
		];
		const at = buttons.findIndex((b) => b.dataset.removeAttachment === id);
		return buttons[at + 1] ?? buttons[at - 1] ?? uploadButton.current;
	}

	async function confirmDelete() {
		const target = confirm.item;
		if (!target) return;
		setError(null);
		const next = focusTargetAfter(target.id);
		try {
			await remove.mutateAsync(target.id);
			confirm.finish();
			// The dialog hands the focus back when it closes: to a control that still exists.
			confirm.dialogProps.returnFocusTo.current = next;
		} catch (e) {
			setError(e instanceof Error ? e.message : t("errors.generic"));
		}
	}

	return (
		<section
			ref={section}
			aria-labelledby="attachments-title"
			className={styles.section}
		>
			<div className={styles.sectionHead}>
				<h2 id="attachments-title" className={styles.sectionTitle}>
					{t("task.attachments")}
				</h2>
				<Button
					ref={uploadButton}
					size="sm"
					loading={uploading}
					disabled={readOnly}
					onClick={() => picker.current?.click()}
				>
					<PlusIcon />
					{t("task.attachments.upload")}
				</Button>
				<input
					ref={picker}
					type="file"
					multiple
					hidden
					tabIndex={-1}
					aria-hidden="true"
					data-testid="attachment-input"
					onChange={(e) => void onFiles(e.target.files)}
				/>
			</div>
			{task.attachments.length === 0 ? (
				<p className={styles.muted}>{t("task.attachments.empty")}</p>
			) : (
				<ul className={styles.refList}>
					{task.attachments.map((file) => (
						<li key={file.id} className={styles.refItem}>
							<div className={styles.fileInfo}>
								<a
									href={file.url}
									download={file.name}
									className={styles.fileName}
								>
									{file.name}
								</a>
								<span className={styles.muted}>
									{t("task.attachments.meta", {
										size: formatBytes(file.size, locale),
										name:
											(file.uploadedBy && people.get(file.uploadedBy)?.name) ||
											t("task.unknownPerson"),
										when: formatDate(file.createdAt, locale),
									})}
								</span>
							</div>
							<Button
								size="sm"
								variant="ghost"
								disabled={readOnly}
								data-remove-attachment={file.id}
								aria-label={t("task.attachments.delete", { name: file.name })}
								onClick={(e) =>
									confirm.openFor(file)({
										triggerRef: { current: e.currentTarget },
									})
								}
							>
								<CloseIcon size={14} />
							</Button>
						</li>
					))}
				</ul>
			)}
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("task.attachments.delete.title", {
					name: confirm.item?.name ?? "",
				})}
				description={t("task.attachments.delete.description")}
				confirmLabel={t("task.delete")}
				pending={remove.isPending}
				error={error}
				onConfirm={() => void confirmDelete()}
			/>
		</section>
	);
}
