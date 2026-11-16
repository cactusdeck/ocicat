import type { TemplateDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useT } from "../../i18n";
import { Field, Select } from "../../ui";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { DroppedNotice } from "./DroppedNotice";
import styles from "./Tasks.module.css";

/** Radix cannot hold an empty value: "no template" travels under this name inside the select. */
const NONE = "__none__";

/**
 * The templates of the project as a choice above the create form. Choosing one hands it to
 * `onApply` (null = no template); when the person already changed the form, the change waits for
 * their yes, so typing is never replaced by surprise. Says what the template removed and what
 * sub-tasks it will add.
 */
export function TemplatePicker({
	projectId,
	templates,
	selected,
	dirty,
	onApply,
}: {
	projectId: string;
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

	const subtasks = selected?.body.subtasks ?? [];
	return (
		<>
			<Field label={t("templates.picker.label")}>
				<Select
					value={selected?.id ?? NONE}
					onValueChange={choose}
					options={[
						{ value: NONE, label: t("templates.picker.none") },
						...templates.map((x) => ({ value: x.id, label: x.name })),
					]}
				/>
			</Field>
			{selected ? (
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
			) : null}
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
