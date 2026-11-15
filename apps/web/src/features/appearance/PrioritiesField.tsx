import {
	PRIORITIES,
	PRIORITY_ICON_NAMES,
	type PrioritiesAppearance,
	type PriorityAppearance,
	type PriorityIconName,
} from "@cactusdeck/pulso-shared";
import { useT } from "../../i18n";
import { Select } from "../../ui";
import { PRIORITY_ICON_COMPONENTS } from "../../ui/icons";
import { COLOR_OPTIONS } from "../../ui/options";
import styles from "./Appearance.module.css";

const NEUTRAL = "neutral";

export interface PrioritiesFieldProps {
	value: PrioritiesAppearance;
	onChange(next: PrioritiesAppearance): void;
}

/** Each priority's palette color (or neutral) and icon; both are selects, so the keyboard works as everywhere. */
export function PrioritiesField({ value, onChange }: PrioritiesFieldProps) {
	const t = useT();
	const colors = [
		{ value: NEUTRAL, label: t("appearance.priorities.neutral") },
		...COLOR_OPTIONS.map((name) => ({
			value: name,
			label: t(`color.${name}`),
			icon: (
				<span
					className={styles.dot}
					style={{ background: `var(--color-${name})` }}
				/>
			),
		})),
	];
	const icons = PRIORITY_ICON_NAMES.map((name) => {
		const Glyph = PRIORITY_ICON_COMPONENTS[name];
		return {
			value: name,
			label: t(`appearance.icon.${name}`),
			icon: <Glyph size={16} />,
		};
	});
	const set = (
		p: (typeof PRIORITIES)[number],
		patch: Partial<PriorityAppearance>,
	) => onChange({ ...value, [p]: { ...value[p], ...patch } });
	return (
		<fieldset className={styles.priorities}>
			<legend className={styles.legend}>{t("appearance.priorities")}</legend>
			<p className={styles.help}>{t("appearance.priorities.description")}</p>
			{PRIORITIES.map((p) => {
				const name = t(`priority.${p}`);
				return (
					<div key={p} className={styles.priorityRow}>
						<span className={styles.priorityName}>{name}</span>
						<Select
							options={colors}
							value={value[p].color ?? NEUTRAL}
							aria-label={t("appearance.priorities.color", { priority: name })}
							onValueChange={(v) =>
								set(p, {
									color:
										v === NEUTRAL
											? null
											: (COLOR_OPTIONS.find((c) => c === v) ?? null),
								})
							}
						/>
						<Select
							options={icons}
							value={value[p].icon}
							aria-label={t("appearance.priorities.icon", { priority: name })}
							onValueChange={(v) =>
								set(p, {
									icon:
										PRIORITY_ICON_NAMES.find(
											(i): i is PriorityIconName => i === v,
										) ?? value[p].icon,
								})
							}
						/>
					</div>
				);
			})}
		</fieldset>
	);
}
