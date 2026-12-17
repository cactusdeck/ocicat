import { useMilestones } from "../../api/milestones";
import { useT } from "../../i18n";
import { Field, Select, type SelectOption } from "../../ui";
import { BlankIcon, FlagIcon } from "../../ui/icons";
import { openMilestones } from "../milestones/milestoneModel";

const NONE = "none";
const icon = <FlagIcon size={14} />;

/**
 * The milestone of a task: the workspace's milestones that are not closed (by target date), then
 * "Sin hito". A task that sits in a milestone that has closed since still shows it (it cannot be
 * picked again). Never drawn for a guest, who does not see milestones: the caller decides.
 */
export function MilestoneField({
	workspaceId,
	value,
	readOnly,
	onChange,
}: {
	workspaceId: string;
	/** The id of the milestone, or null. */
	value: string | null;
	readOnly: boolean;
	onChange(milestoneId: string | null): void;
}) {
	const t = useT();
	const milestones = useMilestones(workspaceId);
	const all = milestones.data ?? [];
	const options: SelectOption[] = [
		...openMilestones(all).map((m) => ({ value: m.id, label: m.name, icon })),
		{
			value: NONE,
			label: t("task.milestone.none"),
			icon: <BlankIcon size={14} />,
		},
	];
	// What the task has now is always in the list, or the control would show nothing.
	if (value !== null && !options.some((o) => o.value === value)) {
		const held = all.find((m) => m.id === value);
		options.unshift({
			value,
			label: held ? held.name : "…",
			icon,
			disabled: true,
		});
	}
	return (
		<Field label={t("task.milestone")}>
			<Select
				value={value ?? NONE}
				disabled={readOnly}
				onValueChange={(next) => onChange(next === NONE ? null : next)}
				options={options}
			/>
		</Field>
	);
}
