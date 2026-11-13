import { AlertIcon } from "../../ui/icons";
import styles from "./FormError.module.css";

/** The place a request-level failure appears, at the top of a form or section. */
export function FormError({ message }: { message: string | null | undefined }) {
	if (!message) return null;
	return (
		<div role="alert" className={styles.error}>
			<AlertIcon size={16} />
			<span>{message}</span>
		</div>
	);
}
