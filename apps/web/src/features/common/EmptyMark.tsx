import styles from "./table.module.css";

const DASH = "—";

/** A dash for "nothing here", named for assistive tech so a screen reader does not read punctuation. */
export function EmptyMark({ label }: { label: string }) {
	return (
		<span role="img" aria-label={label} className={styles.muted}>
			{DASH}
		</span>
	);
}
