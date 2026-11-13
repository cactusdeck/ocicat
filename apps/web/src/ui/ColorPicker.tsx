import type { ColorName } from "@cactusdeck/pulso-shared";
import { useT } from "../i18n";
import styles from "./ColorPicker.module.css";
import { colorVars } from "./colors";
import { CheckIcon } from "./icons";
import { COLOR_OPTIONS } from "./options";
import { useRadioKeys } from "./useRadioKeys";

export interface ColorPickerProps {
	value: ColorName;
	onChange(next: ColorName): void;
	"aria-label": string;
}

/** The project palette as a radiogroup: arrows move and select, one swatch is in the tab order. */
export function ColorPicker({
	value,
	onChange,
	"aria-label": label,
}: ColorPickerProps) {
	const t = useT();
	const { group, onKeyDown } = useRadioKeys(COLOR_OPTIONS, value, onChange);
	return (
		<div
			ref={group}
			role="radiogroup"
			aria-label={label}
			className={styles.group}
			onKeyDown={onKeyDown}
		>
			{COLOR_OPTIONS.map((name) => {
				const checked = name === value;
				return (
					// biome-ignore lint/a11y/useSemanticElements: a swatch button in a roving-tabindex radiogroup (native radios cannot be styled as swatches)
					<button
						key={name}
						type="button"
						role="radio"
						aria-checked={checked}
						aria-label={t(`color.${name}`)}
						title={t(`color.${name}`)}
						tabIndex={checked ? 0 : -1}
						className={styles.swatch}
						style={colorVars(name)}
						onClick={() => onChange(name)}
					>
						{checked ? <CheckIcon size={14} strokeWidth={2} /> : null}
					</button>
				);
			})}
		</div>
	);
}
