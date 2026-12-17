import type { TaskClaimDTO, TaskDetailDTO } from "@ocicat/shared";
import * as RadixDialog from "@radix-ui/react-dialog";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useLabels } from "../../api/labels";
import { useProject, useProjectPeople } from "../../api/projects";
import {
	type TaskPatch,
	useDeleteTask,
	useRestoreTask,
	useUpdateTask,
	useUploadAttachment,
} from "../../api/tasks";
import { ExtensionTaskSections } from "../../extensions/Slot";
import { useLocale, useT } from "../../i18n";
import { lastTaskChange } from "../../realtime/lastChange";
import { useAnnounceHere } from "../../realtime/usePresence";
import { Button, Menu, useMenuDialog, useToast } from "../../ui";
import { CloseIcon, MoreIcon } from "../../ui/icons";
import { ActivitySection } from "../activity/ActivitySection";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { Notice } from "../common/Notice";
import { FOCUS_HEADING_STATE } from "../common/useFocusHeadingOnArrival";
import { PresenceAvatars } from "../presence/PresenceAvatars";
import { ProjectBadge } from "../projects/ProjectBadge";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { AttachmentsSection } from "./AttachmentsSection";
import { BackLink } from "./BackLink";
import { DescriptionEditor } from "./DescriptionEditor";
import { DevelopmentSection } from "./DevelopmentSection";
import { useDraftGuard } from "./DraftChanged";
import { forgetDrafts } from "./drafts";
import { FollowButton, FollowHint } from "./FollowButton";
import { MarkdownView } from "./MarkdownView";
import { RelationsSection } from "./RelationsSection";
import { SaveAsTemplateDialog } from "./SaveAsTemplateDialog";
import { SubtasksSection } from "./SubtasksSection";
import { SurfaceSwitch } from "./SurfaceSwitch";
import { ExpandIcon } from "./sheetIcons";
import { FROM_SHEET } from "./sheetNavigation";
import styles from "./TaskDetail.module.css";
import { TaskProperties } from "./TaskProperties";
import { TitleEditor } from "./TitleEditor";

/**
 * One task, whole: the same editing on the full page and in the side panel. In the panel
 * (`variant="peek"`) the title is an `h2` (the page behind keeps its `h1`), the top row gains the
 * way to the full page and the way to close it, and the properties come right after the description.
 */
/** The longest a timer may wait (setTimeout overflows above 2^31 ms). */
const MAX_WAIT_MS = 2_000_000_000;

/**
 * "Tomada por X hasta las 15:30" (with the day when it does not end today). It takes itself away at
 * the instant the claim runs out, with nothing else on the page changing.
 */
function ClaimNotice({ claim }: { claim: TaskClaimDTO }) {
	const t = useT();
	const { locale } = useLocale();
	const [now, setNow] = useState(() => Date.now());
	const left = claim.expiresAt - now;
	useEffect(() => {
		if (left <= 0) return;
		const timer = setTimeout(
			() => setNow(Date.now()),
			Math.min(left, MAX_WAIT_MS) + 50,
		);
		return () => clearTimeout(timer);
	}, [left]);
	if (left <= 0) return null;
	const end = new Date(claim.expiresAt);
	const time = new Intl.DateTimeFormat(locale, {
		hour: "2-digit",
		minute: "2-digit",
	}).format(end);
	const today = end.toDateString() === new Date(now).toDateString();
	return (
		<div className={styles.notice}>
			<Notice>
				{today
					? t("task.claim", { name: claim.name, time })
					: t("task.claim.day", {
							name: claim.name,
							time,
							day: new Intl.DateTimeFormat(locale, {
								day: "numeric",
								month: "short",
							}).format(end),
						})}
			</Notice>
		</div>
	);
}

export function TaskDetail({
	task,
	variant,
	onDeleted,
}: {
	task: TaskDetailDTO;
	variant: "page" | "peek";
	/** Panel only: the task was deleted from it, so the panel has to go. */
	onDeleted?: () => void;
}) {
	const t = useT();
	const toast = useToast();
	const navigate = useNavigate();
	// `isGuest` only picks the words of the read-only notice; what may change is `rights`.
	const { workspace, isGuest } = useShell();
	const slug = workspace?.slug ?? "";
	const workspaceId = workspace?.id ?? "";
	// From a workspace view too: the project's details (in cache) say what the person may do in it.
	const project = useProject(workspaceId, task.project.key).data;
	const rights = useProjectRights(project);
	const peopleQuery = useProjectPeople(task.projectId);
	const labelsQuery = useLabels(workspaceId);
	const update = useUpdateTask(task);
	const del = useDeleteTask();
	const restore = useRestoreTask();
	const upload = useUploadAttachment(task.id);
	const removeDialog = useMenuDialog();
	const templateDialog = useMenuDialog();
	useAnnounceHere([{ projectId: task.projectId }, { taskId: task.id }]);
	const { guard, saved } = useDraftGuard(task.updatedAt, task.id);
	const [editingDescription, setEditingDescription] = useState(false);
	// Leaving the task forgets what was typed in it, unless it is being deleted under the person.
	const taskId = task.id;
	useEffect(
		() => () => {
			if (lastTaskChange(taskId)?.op !== "deleted") forgetDrafts(taskId);
		},
		[taskId],
	);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const followHintId = useId();

	const people = peopleQuery.data;
	const peopleById = useMemo(
		() => new Map((people ?? []).map((p) => [p.id, p])),
		[people],
	);
	const archived = project?.archivedAt != null;
	// The words for a guest name who they are in the workspace; anyone else is told why in general.
	const reason =
		!rights.write && isGuest
			? "guest"
			: archived
				? "archived"
				: !rights.write
					? "rights"
					: null;
	// Until the project is known nothing can be edited: statuses and access come from it.
	const readOnly = reason !== null || project === undefined;
	const link = `${window.location.origin}/w/${slug}/t/${task.ref}`;

	const errorTitle = (error: unknown) =>
		error instanceof Error ? error.message : t("errors.generic");

	/** Applies a change at once; resolves false (and says why) when the server refused it. */
	async function save(patch: TaskPatch): Promise<boolean> {
		try {
			const done = await update.mutateAsync(patch);
			// What this tab saved is not somebody else's change to a draft in the open.
			saved(done.updatedAt);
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
		if (variant === "peek") onDeleted?.();
		else
			navigate(`/w/${slug}/p/${task.project.key}`, {
				state: FOCUS_HEADING_STATE,
			});
	}

	const peek = variant === "peek";
	const description = (
		<section aria-labelledby="description-title" className={styles.section}>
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
					current={task.description}
					guard={guard}
					people={peopleById}
					onCancel={() => {
						guard.report("description", null);
						setEditingDescription(false);
					}}
					onUpload={(file, name) => upload.mutateAsync({ file, name })}
					onSave={async (next) => {
						if (next === task.description) {
							guard.report("description", null);
							setEditingDescription(false);
							return true;
						}
						const ok = await save({ description: next });
						if (ok) {
							guard.report("description", null);
							setEditingDescription(false);
						}
						return ok;
					}}
				/>
			) : task.description.trim() === "" ? (
				<p className={styles.muted}>{t("task.description.empty")}</p>
			) : (
				<MarkdownView source={task.description} people={peopleById} />
			)}
		</section>
	);
	const rest: ReactNode = (
		<>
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
			<DevelopmentSection task={task} />
			<ExtensionTaskSections taskId={task.id} projectId={task.projectId} />
			<AttachmentsSection task={task} people={peopleById} readOnly={readOnly} />
			<ActivitySection
				task={task}
				project={project}
				people={people ?? []}
				peopleById={peopleById}
				labels={labelsQuery.data ?? []}
				slug={slug}
				canComment={project !== undefined && !archived && rights.comment}
			/>
		</>
	);
	const properties = (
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
	);

	// Following is reading: a guest or an archived project can follow too.
	const follow = (
		<div className={styles.follow}>
			<FollowButton
				target={{ type: "task", id: task.id }}
				following={task.following}
				describedBy={followHintId}
			/>
			<FollowHint
				id={followHintId}
				type="task"
				following={task.following}
				className={styles.followHint}
			/>
		</div>
	);

	return (
		<div className={peek ? styles.peek : styles.page}>
			<div className={styles.top}>
				{peek ? null : <BackLink task={task} />}
				<Link
					to={`/w/${slug}/p/${task.project.key}`}
					className={styles.projectLink}
				>
					<ProjectBadge project={task.project} />
				</Link>
				<span className={styles.ref}>{task.ref}</span>
				<div className={styles.topActions}>
					<PresenceAvatars
						scope={{ taskId: task.id }}
						projectId={task.projectId}
					/>
					{peek ? (
						<>
							<SurfaceSwitch />
							<Link
								to={`/w/${slug}/t/${task.ref}`}
								// The page's «Volver» can then go Back, to this sheet.
								state={{ [FROM_SHEET]: true }}
								className={styles.openFull}
								aria-label={t("peek.openFull")}
								title={t("peek.openFull")}
							>
								<ExpandIcon />
							</Link>
						</>
					) : (
						<Button size="sm" onClick={() => void copyLink()}>
							{t("task.copyLink")}
						</Button>
					)}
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
							{
								id: "save-template",
								label: t("templates.saveAs"),
								disabled: readOnly,
								onSelect: templateDialog.openFrom,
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
					{peek ? (
						<RadixDialog.Close asChild>
							<Button size="sm" variant="ghost" aria-label={t("peek.close")}>
								<CloseIcon />
							</Button>
						</RadixDialog.Close>
					) : null}
				</div>
			</div>
			<TitleEditor
				level={peek ? 2 : 1}
				title={task.title}
				readOnly={readOnly}
				guard={guard}
				onSave={(title) => save({ title })}
			/>
			{reason ? (
				<div className={styles.notice}>
					<Notice>{t(`task.readonly.${reason}`)}</Notice>
				</div>
			) : null}
			{task.claim ? <ClaimNotice claim={task.claim} /> : null}
			{peek ? (
				<div className={styles.stack}>
					{description}
					{properties}
					{follow}
					{rest}
				</div>
			) : (
				<div className={styles.grid}>
					<div className={styles.main}>
						{description}
						{rest}
					</div>
					<div className={styles.sideColumn}>
						{properties}
						{follow}
					</div>
				</div>
			)}
			<SaveAsTemplateDialog task={task} {...templateDialog.dialogProps} />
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
