import { useQueryClient } from "@tanstack/react-query";
import { NavLink } from "react-router";
import { setUnread, useUnreadCount } from "../../api/notifications";
import { useT } from "../../i18n";
import { useRealtimeEvents } from "../../realtime/RealtimeProvider";
import { InboxIcon } from "../../ui/icons";
import shell from "../shell/Shell.module.css";
import styles from "./InboxBell.module.css";

/** Past this many the badge says "99+". */
const BADGE_MAX = 99;

/**
 * The "Bandeja" link of the sidebar, with the number of unread notices (hidden at 0). The number
 * is asked once; after that it only changes with the `notification` event (and with marking), so
 * a new notice never makes the sidebar ask for the list.
 */
export function InboxBell({
	workspaceId,
	base,
}: {
	workspaceId: string;
	base: string;
}) {
	const t = useT();
	const qc = useQueryClient();
	const unread = useUnreadCount(workspaceId).data ?? 0;
	useRealtimeEvents((event) => {
		if (event.type === "notification" && event.workspaceId === workspaceId)
			setUnread(qc, workspaceId, event.unread);
	});
	return (
		<NavLink
			to={`${base}/inbox`}
			className={shell.link}
			title={t("shell.nav.inbox")}
			aria-label={
				unread > 0 ? t("inbox.linkCount", { count: unread }) : undefined
			}
		>
			<InboxIcon />
			<span className={shell.label}>{t("shell.nav.inbox")}</span>
			{unread > 0 ? (
				<span className={styles.badge} aria-hidden="true">
					{unread > BADGE_MAX ? `${BADGE_MAX}+` : unread}
				</span>
			) : null}
		</NavLink>
	);
}
