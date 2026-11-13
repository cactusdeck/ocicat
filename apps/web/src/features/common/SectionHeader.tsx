import type { ReactNode } from "react";
import styles from "./SectionHeader.module.css";

/** The title row of a settings section: heading, one line of help, and the primary action. */
export function SectionHeader({
	title,
	description,
	actions,
}: {
	title: string;
	description?: string;
	actions?: ReactNode;
}) {
	return (
		<div className={styles.header}>
			<div className={styles.text}>
				<h2 className={styles.title}>{title}</h2>
				{description ? (
					<p className={styles.description}>{description}</p>
				) : null}
			</div>
			{actions ? <div className={styles.actions}>{actions}</div> : null}
		</div>
	);
}
