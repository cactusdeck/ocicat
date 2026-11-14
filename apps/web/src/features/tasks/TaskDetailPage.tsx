import type { TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { ApiError } from "../../api/client";
import { useLabels } from "../../api/labels";
import { useProject, useProjectPeople } from "../../api/projects";
import {
	type TaskPatch,
	useDeleteTask,
	useRestoreTask,
	useTaskByRef,
	useUpdateTask,
	useUploadAttachment,
} from "../../api/tasks";
import { useT } from "../../i18n";
import { Button, Menu, useMenuDialog, useToast } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { ActivitySection } from "../activity/ActivitySection";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { FOCUS_HEADING_STATE } from "../common/useFocusHeadingOnArrival";
import { ProjectBadge } from "../projects/ProjectBadge";
import NotFound from "../shell/NotFound";
import { useShell } from "../shell/ShellContext";
import { AttachmentsSection } from "./AttachmentsSection";
import { DescriptionEditor } from "./DescriptionEditor";
import { MarkdownView } from "./MarkdownView";
import { RelationsSection } from "./RelationsSection";
import { SubtasksSection } from "./SubtasksSection";
import styles from "./TaskDetail.module.css";
import { TaskProperties } from "./TaskProperties";
import { TitleEditor } from "./TitleEditor";

/** `/w/:ws/t/:ref`: one task, whole. A previous reference in the URL is replaced by the current one. */
export default function TaskDetailPage() {
	const t = useT();
	const { workspace } = useShell();
	const { ref } = useParams();
	const query = useTaskByRef(workspace?.id, ref);
	useDocumentTitle(
		query.data ? `${query.data.ref} ${query.data.title}` : undefined,
		workspace?.name,
	);
	if (!workspace) return null;
	if (query.isError) {
		// No access and no such task look the same on purpose.
		if (query.error instanceof ApiError && query.error.status === 404) {
			return <NotFound />;
		}
		return (
			<div className={styles.page}>
				<ErrorState
					message={t("task.loadError")}
					onRetry={() => query.refetch()}
				/>
			</div>
		);
	}
	if (!query.data) {
		return (
			<div className={styles.page} aria-busy="true">
				<Skeleton width="50%" height={32} />
			</div>
		);
	}
	if (query.data.ref !== ref) {
		return <Navigate to={`/w/${workspace.slug}/t/${query.data.ref}`} replace />;
	}
	return <TaskDetail task={query.data} />;
}

function TaskDetail({ task }: { task: TaskDetailDTO }) {
	const t = useT();
	const toast = useToast();
	const navigate = useNavigate();
	const { workspace, isGuest } = useShell();
	const slug = workspace?.slug ?? "";
	const workspaceId = workspace?.id ?? "";
	const project = useProject(workspaceId, task.project.key).data;
	const peopleQuery = useProjectPeople(task.projectId);
	const labelsQuery = useLabels(workspaceId);
	const update = useUpdateTask(task);
	const del = useDeleteTask();
	const restore = useRestoreTask();
	const upload = useUploadAttachment(task.id);
	const removeDialog = useMenuDialog();
	const [editingDescription, setEditingDescription] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);

	const people = peopleQuery.data;
	const peopleById = useMemo(
		() => new Map((people ?? []).map((p) => [p.id, p])),
		[people],
	);
	const archived = project?.archivedAt != null;
	const reason = isGuest ? "guest" : archived ? "archived" : null;
	// Until the project is known nothing can be edited: statuses and access come from it.
	const readOnly = reason !== null || project === undefined;
	const link = `${window.location.origin}/w/${slug}/t/${task.ref}`;

	const errorTitle = (error: unknown) =>
		error instanceof Error ? error.message : t("errors.generic");

	/** Applies a change at once; resolves false (and says why) when the server refused it. */
	async function save(patch: TaskPatch): Promise<boolean> {
		try {
			await update.mutateAsync(patch);
			return true;
		} catch (error) {
			toast.show({ title: errorTitle(error), tone: "error" });
			return false;
		}
	}

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(link);
			toast.show({ title: t("copy.done"), tone: "success" });
		} catch {
			toast.show({ title: t("copy.manual"), description: link, tone: "info" });
		}
	}

	async function confirmDelete() {
		setDeleteError(null);
		try {
			await del.mutateAsync(task);
		} catch (error) {
			setDeleteError(errorTitle(error));
			return;
		}
		removeDialog.dialogProps.onOpenChange(false);
		toast.show({
			title: t("task.deleted", { ref: task.ref }),
			tone: "success",
			action: {
				label: t("task.undo"),
				onSelect: () => {
					restore
						.mutateAsync(task.id)
						.then(() =>
							toast.show({
								title: t("task.restored", { ref: task.ref }),
								tone: "success",
							}),
						)
						.catch((error) =>
							toast.show({ title: errorTitle(error), tone: "error" }),
						);
				},
			},
		});
		navigate(`/w/${slug}/p/${task.project.key}`, {
			state: FOCUS_HEADING_STATE,
		});
	}

	return (
		<div className={styles.page}>
			<div className={styles.top}>
				<Link
					to={`/w/${slug}/p/${task.project.key}`}
					className={styles.projectLink}
				>
					<ProjectBadge project={task.project} />
				</Link>
				<span className={styles.ref}>{task.ref}</span>
				<span className={styles.grow} />
				<Button size="sm" onClick={() => void copyLink()}>
					{t("task.copyLink")}
				</Button>
				<Menu
					align="end"
					trigger={
						<Button size="sm" variant="ghost" aria-label={t("task.menu")}>
							<MoreIcon />
						</Button>
					}
					items={[
						{
							id: "copy",
							label: t("task.copyLink"),
							onSelect: () => void copyLink(),
						},
						{ separator: true },
						{
							id: "delete",
							label: t("task.delete"),
							tone: "danger",
							disabled: readOnly,
							onSelect: removeDialog.openFrom,
						},
					]}
				/>
			</div>
			<TitleEditor
				title={task.title}
				readOnly={readOnly}
				onSave={(title) => save({ title })}
			/>
			{reason ? (
				<div className={styles.notice}>
					<Notice>{t(`task.readonly.${reason}`)}</Notice>
				</div>
			) : null}
			<div className={styles.grid}>
				<div className={styles.main}>
					<section
						aria-labelledby="description-title"
						className={styles.section}
					>
						<div className={styles.sectionHead}>
							<h2 id="description-title" className={styles.sectionTitle}>
								{t("task.description")}
							</h2>
							{editingDescription ? null : (
								<Button
									size="sm"
									disabled={readOnly}
									onClick={() => setEditingDescription(true)}
								>
									{t("task.description.edit")}
								</Button>
							)}
						</div>
						{editingDescription ? (
							<DescriptionEditor
								initial={task.description}
								people={peopleById}
								onCancel={() => setEditingDescription(false)}
								onUpload={(file, name) => upload.mutateAsync({ file, name })}
								onSave={async (description) => {
									if (description === task.description) {
										setEditingDescription(false);
										return true;
									}
									const ok = await save({ description });
									if (ok) setEditingDescription(false);
									return ok;
								}}
							/>
						) : task.description.trim() === "" ? (
							<p className={styles.muted}>{t("task.description.empty")}</p>
						) : (
							<MarkdownView source={task.description} people={peopleById} />
						)}
					</section>
					<SubtasksSection
						task={task}
						project={project}
						slug={slug}
						readOnly={readOnly}
					/>
					<RelationsSection
						task={task}
						project={project}
						workspaceId={workspaceId}
						slug={slug}
						readOnly={readOnly}
					/>
					<AttachmentsSection
						task={task}
						people={peopleById}
						readOnly={readOnly}
					/>
					<ActivitySection
						task={task}
						project={project}
						people={people ?? []}
						peopleById={peopleById}
						labels={labelsQuery.data ?? []}
						slug={slug}
						canComment={project !== undefined && !archived}
					/>
				</div>
				<aside className={styles.side} aria-label={t("task.properties")}>
					<TaskProperties
						task={task}
						project={project}
						people={people ?? []}
						labels={labelsQuery.data ?? []}
						workspaceId={workspaceId}
						readOnly={readOnly}
						onChange={(patch) => void save(patch)}
					/>
				</aside>
			</div>
			<ConfirmDialog
				{...removeDialog.dialogProps}
				title={t("task.delete.title", { ref: task.ref })}
				description={t("task.delete.description")}
				confirmLabel={t("task.delete")}
				pending={del.isPending}
				error={deleteError}
				onConfirm={() => void confirmDelete()}
			/>
		</div>
	);
}
