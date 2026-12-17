import type { ReactNode } from "react";
import { useT } from "../../i18n";
import styles from "./TaskLayout.module.css";

/**
 * A task as a document with a column of properties beside it: the header on top, then the title,
 * any notices and the document on the left, the properties on the right. Below 840 px of its own
 * width (a narrow window, a phone) the column becomes a strip of compact controls right under the
 * title, so the properties still come first. The same layout in the side panel, the centered
 * window and the full page.
 */
export function TaskLayout({
	header,
	title,
	notices,
	column,
	document,
	footer,
}: {
	header: ReactNode;
	title: ReactNode;
	notices?: ReactNode;
	column: ReactNode;
	document: ReactNode;
	footer?: ReactNode;
}) {
	const t = useT();
	return (
		<div className={styles.layout}>
			<div className={styles.grid}>
				<div className={styles.header}>{header}</div>
				<div className={styles.title}>{title}</div>
				{notices ? <div className={styles.notices}>{notices}</div> : null}
				<aside className={styles.column} aria-label={t("task.properties")}>
					{column}
				</aside>
				<div className={styles.document} data-task-document>
					{document}
				</div>
				{footer ? <div className={styles.footer}>{footer}</div> : null}
			</div>
		</div>
	);
}
