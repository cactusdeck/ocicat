import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { AlertIcon } from "../../ui/icons";
import styles from "./states.module.css";

export function EmptyState({
	title,
	description,
	action,
}: {
	title: string;
	description?: string;
	action?: ReactNode;
}) {
	return (
		<div className={styles.state}>
			<p className={styles.title}>{title}</p>
			{description ? <p className={styles.description}>{description}</p> : null}
			{action}
		</div>
	);
}

/** A list that failed to load: say so where it would have been, with a retry. */
export function ErrorState({
	message,
	onRetry,
}: {
	message: string;
	onRetry(): void;
}) {
	const t = useT();
	return (
		<div className={styles.state} role="alert">
			<AlertIcon size={20} />
			<p className={styles.title}>{message}</p>
			<Button size="sm" onClick={onRetry}>
				{t("common.retry")}
			</Button>
		</div>
	);
}
