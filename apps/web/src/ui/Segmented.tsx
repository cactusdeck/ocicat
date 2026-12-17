import type { ReactNode } from "react";
import styles from "./Segmented.module.css";

export interface SegmentedOption {
	value: string;
	label: string;
	icon?: ReactNode;
}

export interface SegmentedProps {
	/** What the choice is about, for screen readers ("View", "Scale"). */
	label: string;
	value: string;
	options: readonly SegmentedOption[];
	onChange(value: string): void;
	/** "md" for the choice that changes the whole page (the view), "sm" for one inside it. */
	size?: "sm" | "md";
	/** Only the icons show; each label stays the button's name and its tooltip. */
	iconOnly?: boolean;
}

/**
 * One choice among a few, drawn as a single piece: a frame with the options inside and the chosen
 * one marked like the current page in the sidebar. Each option is a toggle button (aria-pressed).
 */
export function Segmented({
	label,
	value,
	options,
	onChange,
	size = "sm",
	iconOnly = false,
}: SegmentedProps) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a row of buttons; a fieldset would bring its own box
		<div
			role="group"
			aria-label={label}
			className={styles.track}
			data-size={size}
			data-icon-only={iconOnly ? "" : undefined}
		>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					className={styles.segment}
					aria-pressed={option.value === value}
					title={iconOnly ? option.label : undefined}
					onClick={() => onChange(option.value)}
				>
					{option.icon}
					{iconOnly ? (
						<span className={styles.hidden}>{option.label}</span>
					) : (
						option.label
					)}
				</button>
			))}
		</div>
	);
}
