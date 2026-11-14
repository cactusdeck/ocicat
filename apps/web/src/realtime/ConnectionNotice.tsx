import { useT } from "../i18n";
import { Button } from "../ui";
import styles from "./ConnectionNotice.module.css";
import { useRealtime } from "./RealtimeProvider";

/**
 * Appears after 10 s without the live connection (at once when this tab was refused for being one too
 * many): the page still works, it just refreshes every 30 s.
 * The live region is always in the page and only its content changes, so it is announced.
 */
export function ConnectionNotice() {
	const t = useT();
	const { showNotice, limited, retry } = useRealtime();
	return (
		<div className={styles.notice} role="status">
			{showNotice ? (
				<>
					<span>{t(limited ? "realtime.limit" : "realtime.offline")}</span>
					<Button variant="ghost" size="sm" onClick={retry}>
						{t("realtime.retry")}
					</Button>
				</>
			) : null}
		</div>
	);
}
