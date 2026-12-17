import type { Priority, StatusDTO } from "@ocicat/shared";
import type { useT } from "../../i18n";
import { colorVars, PriorityIcon, type SelectOption } from "../../ui";
import styles from "./Tasks.module.css";

type Translate = ReturnType<typeof useT>;

/** The priorities in the order every select lists them. */
export const PRIORITIES: readonly Priority[] = [
	"none",
	"urgent",
	"high",
	"medium",
	"low",
];

/** The options of a status select: each status by name, after a dot in its color. */
export function statusOptions(statuses: readonly StatusDTO[]): SelectOption[] {
	return statuses.map((s) => ({
		value: s.id,
		label: s.name,
		icon: (
			<span
				className={styles.statusDot}
				style={colorVars(s.color)}
				aria-hidden="true"
			/>
		),
	}));
}

/** The options of a priority select, each after its icon as the installation draws it. */
export function priorityOptions(t: Translate): SelectOption[] {
	return PRIORITIES.map((p) => ({
		value: p,
		label: t(`priority.${p}`),
		icon: <PriorityIcon priority={p} size={14} />,
	}));
}
