import type {
	ActivityItemDTO,
	CommentDTO,
	LabelDTO,
	PersonDTO,
	ProjectDetailDTO,
	Reaction,
	TaskDetailDTO,
} from "@ocicat/shared";
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	useActivity,
	useCreateComment,
	useDeleteComment,
	useSetReaction,
	useUpdateComment,
} from "../../api/activity";
import { useCustomFields } from "../../api/customFields";
import { useCycles } from "../../api/cycles";
import { useMilestones } from "../../api/milestones";
import { useLocale, useT } from "../../i18n";
import { Button, Spinner, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { Skeleton } from "../common/Skeleton";
import { scrollByWithin } from "../common/scrollParent";
import { ErrorState } from "../common/states";
import { useTargetDialog } from "../common/useTargetDialog";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { reportDraft } from "../tasks/drafts";
import styles from "./Activity.module.css";
import { CommentComposer } from "./CommentComposer";
import { CommentItem } from "./CommentItem";
import { EventLine } from "./EventLine";

const TICK_MS = 60_000;

/** The current time, refreshed every minute so "hace 5 minutos" keeps up. */
function useNow() {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), TICK_MS);
		return () => clearInterval(timer);
	}, []);
	return now;
}

const itemKey = (item: ActivityItemDTO) =>
	item.type === "comment"
		? `comment-${item.comment.id}`
		: `event-${item.event.id}`;

/**
 * Comments (`filter="comment"`) or comments and history (`"all"`) of one task as a single timeline:
 * the oldest on top, the newest at the bottom. The box that writes the next comment is under the
 * comments only. "Ver anteriores" brings older items in above without moving what is on screen.
 */
export function ActivitySection({
	task,
	project,
	people,
	peopleById,
	labels,
	slug,
	canComment,
	filter,
}: {
	task: TaskDetailDTO;
	project: ProjectDetailDTO | undefined;
	people: readonly PersonDTO[];
	peopleById: ReadonlyMap<string, PersonDTO>;
	labels: readonly LabelDTO[];
	slug: string;
	/** Who may write here at all: not while the project is archived or still unknown. */
	canComment: boolean;
	filter: "comment" | "all";
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	// `isGuest` for the workspace's milestones only; what may change here is `rights`.
	const { me, isAdmin, isGuest, workspace } = useShell();
	const meId = me.user.id;
	const now = useNow();
	const onlyComments = filter === "comment";
	const activity = useActivity(task.id, onlyComments ? "comment" : undefined);
	const headingId = useId();
	const create = useCreateComment(task.id);
	const update = useUpdateComment(task.id);
	const remove = useDeleteComment(task.id);
	const react = useSetReaction(task.id);
	const confirm = useTargetDialog<CommentDTO>();
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const section = useRef<HTMLElement>(null);
	const heading = useRef<HTMLHeadingElement>(null);
	const archived = project?.archivedAt != null;
	const rights = useProjectRights(project);

	// The pages arrive newest first; the timeline reads oldest first.
	const items = useMemo(() => {
		const seen = new Set<string>();
		const list: ActivityItemDTO[] = [];
		for (const page of activity.data?.pages ?? []) {
			for (const item of page.items) {
				const key = itemKey(item);
				if (seen.has(key)) continue;
				seen.add(key);
				list.push(item);
			}
		}
		return list.reverse();
	}, [activity.data]);

	const fields = useCustomFields(task.projectId).data;
	// Asked for only where cycles are on, or where the history already mentions one (cycles can be turned off later).
	const mentionsCycles = items.some(
		(item) => item.type === "event" && item.event.kind === "cycle",
	);
	const cycles = useCycles(
		task.projectId,
		project?.cyclesEnabled === true || mentionsCycles,
	).data;
	// A guest does not see milestones (nor their lines in the history): nothing is asked for them.
	const milestones = useMilestones(workspace?.id, !isGuest).data;
	const lookups = useMemo(
		() => ({
			fields: new Map((fields ?? []).map((f) => [f.id, f])),
			cycles: new Map((cycles ?? []).map((c) => [c.id, c])),
			milestones: new Map((milestones ?? []).map((m) => [m.id, m])),
			slug,
			people: peopleById,
			statuses: new Map((project?.statuses ?? []).map((s) => [s.id, s])),
			labels: new Map(labels.map((l) => [l.id, l])),
			links: new Map(task.links.map((l) => [l.id, l])),
		}),
		[slug, peopleById, project, labels, fields, cycles, milestones, task.links],
	);

	// ---- older items: keep what is on screen where it is ----
	const anchor = useRef<{ key: string; top: number } | null>(null);
	const loadingOlder = useRef(false);
	const hasOlder = Boolean(activity.hasNextPage);
	const firstKey = items[0] ? itemKey(items[0]) : null;

	const showOlder = useCallback(async () => {
		if (loadingOlder.current) return;
		loadingOlder.current = true;
		const first =
			section.current?.querySelector<HTMLElement>("[data-activity-id]");
		if (first?.dataset.activityId) {
			anchor.current = {
				key: first.dataset.activityId,
				top: first.getBoundingClientRect().top,
			};
		}
		const result = await activity.fetchNextPage();
		loadingOlder.current = false;
		if (result.isError) {
			anchor.current = null;
			toast.show({ title: t("activity.olderError"), tone: "error" });
		} else if (!result.hasNextPage) {
			// The button that had the focus is gone: the section heading takes it.
			heading.current?.focus();
		}
	}, [activity.fetchNextPage, t, toast]);

	// Runs when older items were put above: scroll by exactly how far the anchor was pushed down.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the first item changing is the trigger
	useLayoutEffect(() => {
		const saved = anchor.current;
		if (!saved) return;
		anchor.current = null;
		const el = [
			...(section.current?.querySelectorAll<HTMLElement>(
				"[data-activity-id]",
			) ?? []),
		].find((node) => node.dataset.activityId === saved.key);
		if (!el) return;
		const delta = el.getBoundingClientRect().top - saved.top;
		if (delta !== 0) scrollByWithin(el, delta);
	}, [firstKey]);

	// ---- writing ----
	const errorTitle = (error: unknown) =>
		error instanceof Error ? error.message : t("errors.generic");

	async function send(body: string): Promise<boolean> {
		try {
			await create.mutateAsync(body);
			return true;
		} catch (error) {
			toast.show({ title: errorTitle(error), tone: "error" });
			return false;
		}
	}

	async function save(comment: CommentDTO, body: string): Promise<boolean> {
		try {
			await update.mutateAsync({ id: comment.id, body });
			return true;
		} catch (error) {
			toast.show({ title: errorTitle(error), tone: "error" });
			return false;
		}
	}

	async function toggleReaction(
		comment: CommentDTO,
		reaction: Reaction,
		on: boolean,
	) {
		try {
			await react.mutateAsync({ comment, reaction, on, userId: meId });
		} catch (error) {
			toast.show({ title: errorTitle(error), tone: "error" });
		}
	}

	async function confirmDelete() {
		const target = confirm.item;
		if (!target) return;
		setDeleteError(null);
		try {
			await remove.mutateAsync(target.id);
		} catch (error) {
			setDeleteError(errorTitle(error));
			return;
		}
		// Whatever had the focus is gone: the page heading takes it, and a notice says what happened.
		confirm.finish();
		toast.show({ title: t("activity.comment.deleted"), tone: "success" });
	}

	return (
		<section
			ref={section}
			aria-labelledby={headingId}
			className={styles.section}
		>
			{/* The tab above says it on screen; the heading is for reading and for the focus. */}
			<h2 ref={heading} id={headingId} tabIndex={-1} className={styles.srOnly}>
				{onlyComments ? t("activity.tabs.comments") : t("activity.title")}
			</h2>
			{activity.isError && !activity.data ? (
				<ErrorState
					message={t("activity.loadError")}
					onRetry={() => void activity.refetch()}
				/>
			) : !activity.data ? (
				<div aria-busy="true" className={styles.skeleton}>
					<Skeleton width="70%" height={16} />
					<Skeleton width="50%" height={16} />
				</div>
			) : (
				<>
					{hasOlder ? (
						<div className={styles.older}>
							<Button
								size="sm"
								aria-busy={activity.isFetchingNextPage || undefined}
								aria-disabled={activity.isFetchingNextPage || undefined}
								onClick={() => void showOlder()}
							>
								{activity.isFetchingNextPage ? (
									<Spinner size={14} decorative />
								) : null}
								{t("activity.older")}
							</Button>
						</div>
					) : null}
					{items.length === 0 ? (
						<p className={styles.muted}>
							{onlyComments
								? t("activity.comments.empty")
								: t("activity.empty")}
						</p>
					) : (
						<ol
							className={styles.timeline}
							aria-label={
								onlyComments ? t("activity.tabs.comments") : t("activity.list")
							}
						>
							{items.map((item) =>
								item.type === "event" ? (
									<EventLine
										key={itemKey(item)}
										event={item.event}
										lookups={lookups}
										now={now}
										locale={locale}
										workspaceId={workspace?.id}
										canUndo={
											rights.write &&
											!archived &&
											(isAdmin || item.event.actorId === meId)
										}
									/>
								) : (
									<CommentItem
										key={itemKey(item)}
										comment={item.comment}
										people={people}
										peopleById={peopleById}
										meId={meId}
										canEdit={
											!archived &&
											rights.comment &&
											item.comment.authorId === meId
										}
										canDelete={
											!archived &&
											rights.comment &&
											(item.comment.authorId === meId || isAdmin)
										}
										locked={!canComment}
										reactionBusy={
											react.isPending &&
											react.variables?.comment.id === item.comment.id
										}
										now={now}
										locale={locale}
										onSave={save}
										onDelete={(comment, trigger) =>
											confirm.openFor(comment)({
												triggerRef: { current: trigger },
											})
										}
										onReact={(comment, reaction, on) =>
											void toggleReaction(comment, reaction, on)
										}
									/>
								),
							)}
						</ol>
					)}
				</>
			)}
			{canComment && onlyComments ? (
				<CommentComposer
					people={people}
					label={t("activity.comment.label")}
					submitLabel={t("activity.comment.submit")}
					clearOnSuccess
					onDraft={(text) => reportDraft(task.id, "comment", text)}
					onSubmit={send}
				/>
			) : null}
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("activity.comment.deleteTitle")}
				description={t("activity.comment.deleteDescription")}
				confirmLabel={t("activity.comment.delete")}
				pending={remove.isPending}
				error={deleteError}
				onConfirm={() => void confirmDelete()}
			/>
		</section>
	);
}
