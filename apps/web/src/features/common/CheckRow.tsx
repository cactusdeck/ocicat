import type { ReactNode } from "react";
import styles from "./CheckRow.module.css";

/** A labelled native checkbox on its own row. */
export function CheckRow({
	checked,
	onChange,
	disabled,
	describedBy,
	flush,
	children,
}: {
	checked: boolean;
	onChange(checked: boolean): void;
	disabled?: boolean;
	/** The id of text that explains the box (why it is disabled, say). */
	describedBy?: string;
	/** On its own in a form (not in a list of boxes): the box lines up with the fields' left edge. */
	flush?: boolean;
	children: ReactNode;
}) {
	return (
		<label
			className={styles.row}
			data-disabled={disabled || undefined}
			data-flush={flush || undefined}
		>
			<input
				type="checkbox"
				className={styles.box}
				checked={checked}
				disabled={disabled}
				aria-describedby={describedBy}
				onChange={(e) => onChange(e.target.checked)}
			/>
			<span className={styles.content}>{children}</span>
		</label>
	);
}
