import { AlertIcon } from "../../ui/icons";
import styles from "./FormError.module.css";

/** The place a request-level failure appears, at the top of a form or section. */
export function FormError({
	message,
	spaced = false,
}: {
	message: string | null | undefined;
	/** Adds room below, for use above a table or card rather than inside a form. */
	spaced?: boolean;
}) {
	if (!message) return null;
	return (
		<div
			role="alert"
			className={styles.error}
			data-spaced={spaced || undefined}
		>
			<AlertIcon size={16} />
			<span>{message}</span>
		</div>
	);
}
