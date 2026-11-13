import type { ReactNode } from "react";
import { InfoIcon } from "../../ui/icons";
import styles from "./Notice.module.css";

/** A quiet, non-error callout (status, not alert). */
export function Notice({ children }: { children: ReactNode }) {
	return (
		<div role="note" className={styles.notice}>
			<InfoIcon size={16} />
			<span>{children}</span>
		</div>
	);
}
