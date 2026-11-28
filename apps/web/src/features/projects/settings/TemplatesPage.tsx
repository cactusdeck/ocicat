import type { TemplateDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useDeleteTemplate, useTemplates } from "../../../api/templates";
import { useT } from "../../../i18n";
import { Button, Dialog, useToast } from "../../../ui";
import { ConfirmDialog } from "../../common/ConfirmDialog";
import { Notice } from "../../common/Notice";
import { SectionHeader } from "../../common/SectionHeader";
import { ErrorState } from "../../common/states";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { useTargetDialog } from "../../common/useTargetDialog";
import { describeError } from "../../common/validation";
import { useShell } from "../../shell/ShellContext";
import { DroppedNotice } from "../../tasks/DroppedNotice";
import { useCurrentProject } from "../ProjectContext";
import { useProjectRights } from "../useProjectRights";
import styles from "./ProjectSettings.module.css";
import { TemplateForm } from "./TemplateForm";

/** The task templates of the project: add, edit (same form as a task plus its sub-tasks), delete. */
export default function TemplatesPage() {
	const t = useT();
	const project = useCurrentProject();
	// `isGuest` only picks the words of the notice; what may change is `rights`.
	const { workspace, isGuest } = useShell();
	const rights = useProjectRights(project);
	const templates = useTemplates(project.id);
	const edit = useTargetDialog<TemplateDTO | null>();
	const remove = useTargetDialog<TemplateDTO>();
	// Changing the templates is `project.write`, as on the server.
	const readOnly = !rights.write;
	useDocumentTitle(
		`${t("projectSettings.templates")} · ${project.name}`,
		workspace?.name,
	);
	const list = templates.data ?? [];

	let body: React.ReactNode;
	if (templates.isError) {
		body = (
			<ErrorState
				message={t("templates.loadError")}
				onRetry={() => templates.refetch()}
			/>
		);
	} else if (!templates.data) {
		body = null;
	} else if (list.length === 0) {
		body = <p className={styles.count}>{t("templates.empty")}</p>;
	} else {
		body = (
			<ul className={styles.list}>
				{list.map((template) => (
					<li
						key={template.id}
						aria-label={template.name}
						className={styles.fieldItem}
					>
						<div className={styles.fieldRow}>
							<span className={styles.grow}>{template.name}</span>
							<span className={styles.count}>
								{template.body.subtasks.length === 1
									? t("templates.subtaskCountOne")
									: t("templates.subtaskCount", {
											count: template.body.subtasks.length,
										})}
							</span>
							{readOnly ? null : (
								<>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("templates.editOf", { name: template.name })}
										onClick={(e) =>
											edit.openFor(template)({
												triggerRef: { current: e.currentTarget },
											})
										}
									>
										{t("templates.edit")}
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("templates.deleteOf", {
											name: template.name,
										})}
										onClick={(e) =>
											remove.openFor(template)({
												triggerRef: { current: e.currentTarget },
											})
										}
									>
										{t("templates.delete")}
									</Button>
								</>
							)}
						</div>
						{template.dropped.length > 0 ? (
							<div className={styles.fieldRow}>
								<DroppedNotice
									projectId={project.id}
									dropped={template.dropped}
								/>
							</div>
						) : null}
					</li>
				))}
			</ul>
		);
	}

	return (
		<div className={`${styles.card} ${styles.wide}`}>
			<SectionHeader
				title={t("projectSettings.templates")}
				description={t("templates.help")}
				actions={
					readOnly || !templates.data ? null : (
						<Button
							variant="primary"
							onClick={(e) =>
								edit.openFor(null)({ triggerRef: { current: e.currentTarget } })
							}
						>
							{t("templates.new")}
						</Button>
					)
				}
			/>
			{readOnly ? (
				// The words for a guest name who they are in the workspace; anyone else gets the neutral ones.
				<Notice>
					{t(isGuest ? "templates.readOnly" : "templates.readOnly.rights")}
				</Notice>
			) : null}
			{body}
			<Dialog
				{...edit.dialogProps}
				title={edit.item ? t("templates.edit.title") : t("templates.new")}
			>
				{edit.open ? (
					// Inside the dialog, so every opening starts from the stored template.
					<TemplateForm
						project={project}
						template={edit.item ?? undefined}
						onClose={edit.finish}
					/>
				) : null}
			</Dialog>
			<DeleteTemplateDialog control={remove} projectId={project.id} />
		</div>
	);
}

function DeleteTemplateDialog({
	control,
	projectId,
}: {
	control: ReturnType<typeof useTargetDialog<TemplateDTO>>;
	projectId: string;
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteTemplate(projectId);
	const template = control.item;
	const [error, setError] = useState<string | null>(null);

	async function confirm() {
		if (!template) return;
		setError(null);
		try {
			await remove.mutateAsync(template.id);
			toast.show({
				title: t("templates.deleted", { name: template.name }),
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
			title={t("templates.deleteTitle", { name: template?.name ?? "" })}
			description={t("templates.deleteHelp")}
			confirmLabel={t("templates.delete")}
			onConfirm={confirm}
			pending={remove.isPending}
			error={error}
		/>
	);
}
