import type { ProjectDetailDTO } from "@cactusdeck/pulso-shared";
import { useCycles } from "../../api/cycles";
import { useT } from "../../i18n";
import { Field, Select, type SelectOption } from "../../ui";
import { currentCycle, cycleLabel, openCycles } from "../cycles/cycleModel";

const NONE = "none";

/**
 * The cycle of a task: the project's cycles that are not closed, the current one first and named as
 * such, then "Sin ciclo". A task that sits in a cycle that has closed since still shows it (it cannot
 * be picked again). The current cycle is worked out from the list the server answered for today.
 */
export function CycleField({
	project,
	value,
	readOnly,
	onChange,
}: {
	project: ProjectDetailDTO;
	/** The id of the cycle, or null. */
	value: string | null;
	readOnly: boolean;
	onChange(cycleId: string | null): void;
}) {
	const t = useT();
	const cycles = useCycles(project.id);
	const all = cycles.data ?? [];
	const current = currentCycle(all);
	const open = openCycles(all);
	const options: SelectOption[] = [
		...(current
			? [
					{
						value: current.id,
						label: t("task.cycle.current", { name: cycleLabel(current, t) }),
					},
				]
			: []),
		...open
			.filter((c) => c.id !== current?.id)
			.map((c) => ({ value: c.id, label: cycleLabel(c, t) })),
		{ value: NONE, label: t("task.cycle.none") },
	];
	// What the task has now is always in the list, or the control would show nothing.
	if (value !== null && !options.some((o) => o.value === value)) {
		const held = all.find((c) => c.id === value);
		options.unshift({
			value,
			label: held ? cycleLabel(held, t) : "…",
			disabled: true,
		});
	}
	return (
		<Field label={t("task.cycle")}>
			<Select
				value={value ?? NONE}
				disabled={readOnly}
				onValueChange={(next) => onChange(next === NONE ? null : next)}
				options={options}
			/>
		</Field>
	);
}
