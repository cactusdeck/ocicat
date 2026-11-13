import type { ColorName, ProjectIcon } from "@cactusdeck/pulso-shared";
import { useT } from "../i18n";
import { colorVars } from "./colors";
import styles from "./IconPicker.module.css";
import { PROJECT_ICON_COMPONENTS } from "./icons";
import { ICON_OPTIONS } from "./options";
import { useRadioKeys } from "./useRadioKeys";

export interface IconPickerProps {
	value: ProjectIcon;
	/** The chosen icon is painted in this color. */
	color: ColorName;
	onChange(next: ProjectIcon): void;
	"aria-label": string;
}

/** The project icons as a radiogroup: arrows move and select, one icon is in the tab order. */
export function IconPicker({
	value,
	color,
	onChange,
	"aria-label": label,
}: IconPickerProps) {
	const t = useT();
	const { group, onKeyDown } = useRadioKeys(ICON_OPTIONS, value, onChange);
	return (
		<div
			ref={group}
			role="radiogroup"
			aria-label={label}
			className={styles.group}
			onKeyDown={onKeyDown}
		>
			{ICON_OPTIONS.map((name) => {
				const checked = name === value;
				const Glyph = PROJECT_ICON_COMPONENTS[name];
				return (
					// biome-ignore lint/a11y/useSemanticElements: a swatch button in a roving-tabindex radiogroup (native radios cannot be styled as swatches)
					<button
						key={name}
						type="button"
						role="radio"
						aria-checked={checked}
						aria-label={t(`projectIcon.${name}`)}
						title={t(`projectIcon.${name}`)}
						tabIndex={checked ? 0 : -1}
						className={styles.option}
						style={colorVars(color)}
						onClick={() => onChange(name)}
					>
						<Glyph size={18} />
					</button>
				);
			})}
		</div>
	);
}
