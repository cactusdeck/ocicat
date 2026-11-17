import type {
	ProjectDetailDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { type RefObject, useState } from "react";
import { dependencyError, useAddDependency } from "../../api/dependencies";
import { useT } from "../../i18n";
import { Dialog, Select } from "../../ui";
import { announce } from "../common/announce";
import { FormError } from "../common/FormError";
import { TaskPicker } from "../tasks/TaskPicker";
import styles from "./Timeline.module.css";

type Direction = "blocks" | "blockedBy";

/**
 * "Añadir dependencia…" from a bar's menu: the task blocks another, or is blocked by it, chosen with
 * the task picker (a reference reaches other projects too). A refusal stays in the dialog: a cycle
 * names its path, with the tasks the person cannot see said as such.
 */
export function AddDependencyDialog({
	task,
	open,
	onOpenChange,
	returnFocusTo,
	workspaceId,
	project,
}: {
	task: TaskSummaryDTO | null;
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo: RefObject<HTMLElement | null>;
	workspaceId: string;
	project: ProjectDetailDTO;
}) {
	const t = useT();
	const add = useAddDependency(project.id);
	const [direction, setDirection] = useState<Direction>("blocks");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	async function pick(other: { id: string; ref: string }) {
		if (!task) return;
		const [from, to] =
			direction === "blocks"
				? [{ id: task.id, ref: task.ref }, other]
				: [other, { id: task.id, ref: task.ref }];
		setPending(true);
		setError(null);
		try {
			await add.mutateAsync({ from: from.id, to: to.id });
			announce(t("timeline.dependency.added", { from: from.ref, to: to.ref }));
			onOpenChange(false);
		} catch (e) {
			setError(dependencyError(e, t));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					setError(null);
					setDirection("blocks");
				}
				onOpenChange(next);
			}}
			returnFocusTo={returnFocusTo}
			title={task ? t("timeline.dependency.title", { ref: task.ref }) : ""}
		>
			{task ? (
				<div className={styles.dialogBody}>
					<FormError message={error} />
					<Select
						aria-label={t("timeline.dependency.direction")}
						value={direction}
						disabled={pending}
						onValueChange={(v) => setDirection(v as Direction)}
						options={[
							{
								value: "blocks",
								label: t("timeline.dependency.blocks", { ref: task.ref }),
							},
							{
								value: "blockedBy",
								label: t("timeline.dependency.blockedBy", { ref: task.ref }),
							},
						]}
					/>
					<TaskPicker
						autoFocus
						workspaceId={workspaceId}
						project={project}
						excludeId={task.id}
						disabled={pending}
						label={t("timeline.dependency.pick")}
						onPick={(picked) => void pick(picked)}
					/>
				</div>
			) : null}
		</Dialog>
	);
}
