import type { MilestoneDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { Link } from "react-router";
import {
	useDeleteMilestone,
	useMilestones,
	useUpdateMilestone,
} from "../../api/milestones";
import { todayISO } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import { Button, Dialog, type MenuSelectContext, useToast } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { CycleProgress } from "../cycles/CycleProgress";
import NotFound from "../shell/NotFound";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import { formatCalendarDate } from "../tasks/taskDates";
import { MilestoneForm } from "./MilestoneForm";
import styles from "./Milestones.module.css";
import { dueNote, isLate, openMilestones, taskCount } from "./milestoneModel";

/** The button a dialog gives the focus back to when it closes. */
const triggerOf = (e: React.MouseEvent<HTMLElement>) => ({
	triggerRef: { current: e.currentTarget },
});

/**
 * `/w/:ws/milestones`: the workspace's milestones with their progress and target date, the closed
 * ones folded away. Members and admins manage them; a guest does not see them at all (the page is
 * as good as an address that does not exist, and nothing is asked of the server).
 */
export default function MilestonesPage() {
	const { workspace, isGuest } = useShell();
	if (!workspace || isGuest) return <NotFound />;
	return <Milestones workspaceId={workspace.id} slug={workspace.slug} />;
}

function Milestones({
	workspaceId,
	slug,
}: {
	workspaceId: string;
	slug: string;
}) {
	const t = useT();
	const { workspace } = useShell();
	const milestones = useMilestones(workspaceId);
	const edit = useTargetDialog<MilestoneDTO | null>();
	const remove = useTargetDialog<MilestoneDTO>();
	const [showClosed, setShowClosed] = useState(false);
	useDocumentTitle(t("milestones.title"), workspace?.name);
	useFocusHeadingOnArrival();
	const all = milestones.data ?? [];
	const open = openMilestones(all);
	const closed = all.filter((m) => m.closedAt !== null);

	let body: React.ReactNode;
	if (milestones.isError) {
		body = (
			<ErrorState
				message={t("milestones.loadError")}
				onRetry={() => milestones.refetch()}
			/>
		);
	} else if (!milestones.data) {
		body = <Skeleton width="60%" height={20} />;
	} else if (all.length === 0) {
		body = <p className={styles.meta}>{t("milestones.empty")}</p>;
	} else {
		body = (
			<>
				{open.length > 0 ? (
					<section className={styles.section}>
						<h2 className={styles.sectionTitle}>
							{t("milestones.section.open")}
						</h2>
						<MilestoneList
							milestones={open}
							slug={slug}
							onEdit={edit.openFor}
							onDelete={remove.openFor}
							workspaceId={workspaceId}
						/>
					</section>
				) : null}
				{closed.length > 0 ? (
					<section className={styles.section}>
						<Button
							size="sm"
							variant="ghost"
							className={styles.fold}
							aria-expanded={showClosed}
							onClick={() => setShowClosed((v) => !v)}
						>
							{t("milestones.closedToggle", { count: closed.length })}
						</Button>
						{showClosed ? (
							<MilestoneList
								milestones={closed}
								slug={slug}
								onEdit={edit.openFor}
								onDelete={remove.openFor}
								workspaceId={workspaceId}
							/>
						) : null}
					</section>
				) : null}
			</>
		);
	}

	return (
		<div className={shell.page}>
			<h1 className={shell.pageTitle} tabIndex={-1}>
				{t("milestones.title")}
			</h1>
			<div className={styles.row}>
				<p className={styles.meta}>{t("milestones.help")}</p>
				<span className={styles.grow} />
				<Button
					variant="primary"
					onClick={(e) => edit.openFor(null)(triggerOf(e))}
				>
					<PlusIcon />
					{t("milestones.new")}
				</Button>
			</div>
			{body}
			<Dialog
				{...edit.dialogProps}
				title={edit.item ? t("milestones.edit.title") : t("milestones.new")}
			>
				{edit.open ? (
					// Inside the dialog, so every opening starts from what is stored.
					<MilestoneForm
						workspaceId={workspaceId}
						milestone={edit.item ?? undefined}
						onClose={edit.finish}
					/>
				) : null}
			</Dialog>
			<DeleteMilestoneDialog control={remove} workspaceId={workspaceId} />
		</div>
	);
}

function MilestoneList({
	milestones,
	slug,
	workspaceId,
	onEdit,
	onDelete,
}: {
	milestones: readonly MilestoneDTO[];
	slug: string;
	workspaceId: string;
	onEdit(m: MilestoneDTO): (context: MenuSelectContext) => void;
	onDelete(m: MilestoneDTO): (context: MenuSelectContext) => void;
}) {
	return (
		<ul className={styles.list}>
			{milestones.map((m) => (
				<MilestoneItem
					key={m.id}
					milestone={m}
					slug={slug}
					workspaceId={workspaceId}
					onEdit={onEdit(m)}
					onDelete={onDelete(m)}
				/>
			))}
		</ul>
	);
}

function MilestoneItem({
	milestone,
	slug,
	workspaceId,
	onEdit,
	onDelete,
}: {
	milestone: MilestoneDTO;
	slug: string;
	workspaceId: string;
	onEdit(context: MenuSelectContext): void;
	onDelete(context: MenuSelectContext): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const update = useUpdateMilestone(workspaceId);
	const { name } = milestone;
	const isClosed = milestone.closedAt !== null;
	const today = todayISO();
	const note = isClosed ? null : dueNote(milestone, today, t);

	async function toggle() {
		try {
			await update.mutateAsync({ id: milestone.id, closed: !isClosed });
			toast.show({
				title: t(isClosed ? "milestones.reopened" : "milestones.closed", {
					name,
				}),
				tone: "success",
			});
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	return (
		<li aria-label={name} className={styles.item}>
			<div className={styles.row}>
				{/* One click: the workspace's tasks, narrowed to this milestone. */}
				<Link
					to={`/w/${slug}/tasks?f=milestone:${milestone.id}`}
					className={styles.name}
				>
					{name}
				</Link>
				<span className={styles.meta}>
					{milestone.targetDate
						? formatCalendarDate(milestone.targetDate, locale)
						: t("milestones.noTarget")}
				</span>
				{note ? (
					<span
						className={`${styles.meta} ${isLate(milestone, today) ? styles.late : ""}`}
					>
						{note}
					</span>
				) : null}
				<span className={styles.grow} />
				<span className={styles.actions}>
					<Button
						size="sm"
						variant="ghost"
						aria-label={t("milestones.editOf", { name })}
						onClick={(e) => onEdit(triggerOf(e))}
					>
						{t("milestones.edit")}
					</Button>
					<Button
						size="sm"
						variant="ghost"
						aria-label={t(
							isClosed ? "milestones.reopenOf" : "milestones.closeOf",
							{
								name,
							},
						)}
						loading={update.isPending}
						onClick={toggle}
					>
						{t(isClosed ? "milestones.reopen" : "common.close")}
					</Button>
					<Button
						size="sm"
						variant="ghost"
						aria-label={t("milestones.deleteOf", { name })}
						onClick={(e) => onDelete(triggerOf(e))}
					>
						{t("milestones.delete")}
					</Button>
				</span>
			</div>
			{milestone.description ? (
				<p className={styles.description}>{milestone.description}</p>
			) : null}
			<CycleProgress progress={milestone.progress} name={name} />
		</li>
	);
}

function DeleteMilestoneDialog({
	control,
	workspaceId,
}: {
	control: ReturnType<typeof useTargetDialog<MilestoneDTO>>;
	workspaceId: string;
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteMilestone(workspaceId);
	const [error, setError] = useState<string | null>(null);
	const milestone = control.item;
	const name = milestone?.name ?? "";
	const count = milestone ? taskCount(milestone) : 0;
	const help =
		count === 0
			? t("milestones.delete.none")
			: t(
					count === 1 ? "milestones.delete.helpOne" : "milestones.delete.help",
					{ count },
				);

	async function confirm() {
		if (!milestone) return;
		setError(null);
		try {
			await remove.mutateAsync(milestone.id);
			toast.show({ title: t("milestones.deleted", { name }), tone: "success" });
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("milestones.delete.title", { name })}
			description={help}
			confirmLabel={t("milestones.delete.confirm")}
			pending={remove.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}
