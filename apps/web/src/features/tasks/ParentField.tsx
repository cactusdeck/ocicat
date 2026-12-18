import type { ProjectDetailDTO, TaskRefDTO } from "@ocicat/shared";
import { useId, useState } from "react";
import { useT } from "../../i18n";
import { Button, Popover } from "../../ui";
import { TaskChip } from "./TaskChip";
import styles from "./TaskDetail.module.css";
import { type PickedTask, TaskPicker } from "./TaskPicker";

/**
 * The parent of a task: a search over the tasks of its project, and the way to take it out. The
 * choice goes to `onChange` (a task changes at once; a new one keeps it).
 */
export function ParentField({
	project,
	workspaceId,
	readOnly,
	parent,
	excludeId,
	onChange,
}: {
	project: ProjectDetailDTO | undefined;
	workspaceId: string;
	readOnly: boolean;
	/** The parent now, or null. */
	parent: TaskRefDTO | null;
	/** The task itself, which cannot be its own parent. */
	excludeId?: string;
	onChange(parent: TaskRefDTO | null): void;
}) {
	const t = useT();
	const labelId = useId();
	const valueId = useId();
	const [open, setOpen] = useState(false);

	function pick(picked: PickedTask) {
		setOpen(false);
		if (!project) return;
		const status = project.statuses.find((s) => s.id === picked.statusId);
		onChange({
			id: picked.id,
			ref: picked.ref,
			title: picked.title,
			statusCategory: status?.category ?? "unstarted",
			project,
		});
	}

	return (
		<div className={styles.parentField}>
			<span id={labelId} className={styles.propLabel}>
				{t("task.parent")}
			</span>
			<Popover
				aria-label={t("task.parent")}
				open={open}
				onOpenChange={setOpen}
				trigger={
					<button
						type="button"
						className={styles.parentTrigger}
						disabled={readOnly || project === undefined}
						aria-labelledby={`${labelId} ${valueId}`}
					>
						<span id={valueId} className={styles.parentValue}>
							{parent ? (
								<TaskChip task={parent} />
							) : (
								<span className={styles.muted}>{t("task.parent.none")}</span>
							)}
						</span>
					</button>
				}
			>
				{project ? (
					<div className={styles.parentPanel}>
						<TaskPicker
							autoFocus
							workspaceId={workspaceId}
							project={project}
							excludeId={excludeId}
							label={t("task.picker.label")}
							onPick={pick}
						/>
					</div>
				) : null}
			</Popover>
			{parent && !readOnly ? (
				<Button size="sm" variant="ghost" onClick={() => onChange(null)}>
					{t("task.parent.clear")}
				</Button>
			) : null}
		</div>
	);
}
