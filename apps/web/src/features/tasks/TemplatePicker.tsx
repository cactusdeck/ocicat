import type { TemplateDTO } from "@ocicat/shared";
import { useState } from "react";
import { useT } from "../../i18n";
import { Select } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { DroppedNotice } from "./DroppedNotice";
import styles from "./Tasks.module.css";

/** Radix cannot hold an empty value: "no template" travels under this name inside the select. */
const NONE = "__none__";

/**
 * The templates of the project as a choice at the foot of a task being created (the select alone;
 * `TemplateNotes` says what the chosen one removed and adds). Choosing one hands it to `onApply`
 * (null = no template); when the person already changed the task, the change waits for their yes,
 * so typing is never replaced by surprise.
 */
export function TemplatePicker({
	templates,
	selected,
	dirty,
	onApply,
}: {
	templates: readonly TemplateDTO[];
	selected: TemplateDTO | null;
	/** True when the form holds changes the template (or the blank form) did not put there. */
	dirty: boolean;
	onApply(template: TemplateDTO | null): void;
}) {
	const t = useT();
	const [asking, setAsking] = useState<{ to: TemplateDTO | null } | null>(null);

	function choose(value: string) {
		const to =
			value === NONE ? null : (templates.find((x) => x.id === value) ?? null);
		if ((to?.id ?? null) === (selected?.id ?? null)) return;
		if (dirty) setAsking({ to });
		else onApply(to);
	}

	return (
		<>
			<Select
				value={selected?.id ?? NONE}
				onValueChange={choose}
				aria-label={t("templates.picker.label")}
				options={[
					{ value: NONE, label: t("templates.picker.none") },
					...templates.map((x) => ({ value: x.id, label: x.name })),
				]}
			/>
			<ConfirmDialog
				open={asking !== null}
				onOpenChange={(open) => {
					if (!open) setAsking(null);
				}}
				title={t("templates.switch.title")}
				description={t("templates.switch.help")}
				confirmLabel={t("templates.switch.confirm")}
				tone="primary"
				pending={false}
				error={null}
				onConfirm={() => {
					if (asking) onApply(asking.to);
					setAsking(null);
				}}
			/>
		</>
	);
}

/** What the chosen template removed (things that no longer exist) and the sub-tasks it will add. */
export function TemplateNotes({
	projectId,
	selected,
}: {
	projectId: string;
	selected: TemplateDTO | null;
}) {
	const t = useT();
	if (!selected) return null;
	const subtasks = selected.body.subtasks;
	return (
		<div className={styles.templateNotes}>
			<DroppedNotice projectId={projectId} dropped={selected.dropped} />
			{subtasks.length > 0 ? (
				<p className={styles.templateSubtasks}>
					{subtasks.length === 1
						? t("templates.picker.subtasksOne", {
								titles: subtasks.join(", "),
							})
						: t("templates.picker.subtasks", {
								count: subtasks.length,
								titles: subtasks.join(", "),
							})}
				</p>
			) : null}
		</div>
	);
}
