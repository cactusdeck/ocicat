import type { CycleDTO, ProjectDetailDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useCloseCycle, useCycle, useDeleteCycle } from "../../api/cycles";
import { todayISO } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import { Dialog, useToast } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { formatCalendarDate } from "../tasks/taskDates";
import { CycleForm } from "./CycleForm";
import { closeOutcome, cycleLabel } from "./cycleModel";

/** The button a dialog gives the focus back to when it closes. */
export const triggerOf = (e: React.MouseEvent<HTMLElement>) => ({
	triggerRef: { current: e.currentTarget },
});

/**
 * The three dialogs a cycle can open (edit or create, close, delete), one of each for the whole page:
 * the rows and the buttons only say which cycle they are for. Spread `edit`, `close` and `remove` on
 * a button's `onClick`/menu as `openFor(cycle)`.
 */
export function useCycleDialogs() {
	return {
		/** `null` opens the form for a new cycle. */
		edit: useTargetDialog<CycleDTO | null>(),
		close: useTargetDialog<CycleDTO>(),
		remove: useTargetDialog<CycleDTO>(),
	};
}
export type CycleDialogControls = ReturnType<typeof useCycleDialogs>;

export function CycleDialogs({
	project,
	cycles,
	controls,
	onDeleted,
}: {
	project: ProjectDetailDTO;
	cycles: readonly CycleDTO[];
	controls: CycleDialogControls;
	/** After a delete (the cycle is gone: a page about it has to leave). */
	onDeleted?(cycle: CycleDTO): void;
}) {
	const t = useT();
	const { edit } = controls;
	return (
		<>
			<Dialog
				{...edit.dialogProps}
				title={edit.item ? t("cycles.edit.title") : t("cycles.new")}
			>
				{edit.open ? (
					// Inside the dialog, so every opening starts from what is stored.
					<CycleForm
						project={project}
						cycles={cycles}
						cycle={edit.item ?? undefined}
						onClose={edit.finish}
					/>
				) : null}
			</Dialog>
			<CloseCycleDialog
				control={controls.close}
				project={project}
				cycles={cycles}
			/>
			<DeleteCycleDialog
				control={controls.remove}
				projectId={project.id}
				{...(onDeleted ? { onDeleted } : {})}
			/>
		</>
	);
}

function CloseCycleDialog({
	control,
	project,
	cycles,
}: {
	control: CycleDialogControls["close"];
	project: ProjectDetailDTO;
	cycles: readonly CycleDTO[];
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const close = useCloseCycle(project.id);
	const cycle = control.item;
	const [error, setError] = useState<string | null>(null);
	// The unfinished tasks are counted by the server (progress), only while the question is open.
	const detail = useCycle(project.id, cycle?.id, control.open);
	const name = cycle ? cycleLabel(cycle, t) : "";

	let description = t("cycles.close.loading");
	if (detail.isError) description = t("cycles.progress.loadError");
	else if (detail.data && cycle) {
		const today = todayISO();
		const outcome = closeOutcome(cycles, cycle, today);
		// Closed before its planned end, it keeps only the days it used.
		const early = outcome.early
			? `${t("cycles.close.early", {
					from: formatCalendarDate(cycle.startDate, locale),
					to: formatCalendarDate(outcome.endDate, locale),
				})} `
			: "";
		const open =
			detail.data.progress.tasks.unstarted + detail.data.progress.tasks.started;
		if (open === 0) {
			description = `${early}${t("cycles.close.none")} ${t("cycles.close.kept")}`;
		} else {
			const what = t(
				open === 1 ? "cycles.close.openTasksOne" : "cycles.close.openTasks",
				{
					count: open,
				},
			);
			const one = open === 1;
			let where: string;
			if (outcome.next)
				where = t(one ? "cycles.close.toCycleOne" : "cycles.close.toCycle", {
					what,
					cycle: cycleLabel(outcome.next, t),
				});
			else if (!project.cyclesEnabled)
				where = t(one ? "cycles.close.toNoneOne" : "cycles.close.toNone", {
					what,
				});
			else if (outcome.newStart === today)
				where = t(
					one ? "cycles.close.toNewTodayOne" : "cycles.close.toNewToday",
					{ what },
				);
			else
				where = t(one ? "cycles.close.toNewOne" : "cycles.close.toNew", {
					what,
					date: formatCalendarDate(outcome.newStart, locale),
				});
			description = `${early}${where} ${t("cycles.close.kept")}`;
		}
	}

	async function confirm() {
		if (!cycle) return;
		setError(null);
		try {
			await close.mutateAsync(cycle.id);
			toast.show({ title: t("cycles.closed", { name }), tone: "success" });
			control.finish();
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("cycles.close.title", { name })}
			description={description}
			confirmLabel={t("cycles.close.confirm")}
			tone="primary"
			pending={close.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}

function DeleteCycleDialog({
	control,
	projectId,
	onDeleted,
}: {
	control: CycleDialogControls["remove"];
	projectId: string;
	onDeleted?(cycle: CycleDTO): void;
}) {
	const t = useT();
	const toast = useToast();
	const remove = useDeleteCycle(projectId);
	const cycle = control.item;
	const [error, setError] = useState<string | null>(null);
	const name = cycle ? cycleLabel(cycle, t) : "";

	async function confirm() {
		if (!cycle) return;
		setError(null);
		try {
			await remove.mutateAsync(cycle.id);
			toast.show({ title: t("cycles.deleted", { name }), tone: "success" });
			control.finish();
			onDeleted?.(cycle);
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<ConfirmDialog
			{...control.dialogProps}
			title={t("cycles.delete.title", { name })}
			description={t("cycles.delete.help")}
			confirmLabel={t("cycles.delete.confirm")}
			pending={remove.isPending}
			error={error}
			onConfirm={confirm}
		/>
	);
}
