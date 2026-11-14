import { useT } from "../i18n";
import { Button } from "../ui";
import styles from "./ConnectionNotice.module.css";
import { useRealtime } from "./RealtimeProvider";

/** Appears after 10 s without the live connection: the page still works, it just refreshes every 30 s. */
export function ConnectionNotice() {
	const t = useT();
	const { showNotice, retry } = useRealtime();
	if (!showNotice) return null;
	return (
		<div className={styles.notice} role="status">
			<span>{t("realtime.offline")}</span>
			<Button variant="ghost" size="sm" onClick={retry}>
				{t("realtime.retry")}
			</Button>
		</div>
	);
}
