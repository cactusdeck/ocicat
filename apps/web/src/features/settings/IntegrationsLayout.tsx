import { NavLink, Outlet } from "react-router";
import { useT } from "../../i18n";
import { useShell } from "../shell/ShellContext";
import styles from "./Integrations.module.css";

/** Settings → Integraciones (workspace admins): its sections and the page below them. */
export default function IntegrationsLayout() {
	const t = useT();
	const { workspace } = useShell();
	if (!workspace) return null;
	const base = `/w/${workspace.slug}/settings/integrations`;
	return (
		<div>
			<nav aria-label={t("integrations.nav")} className={styles.subnav}>
				<NavLink to={`${base}/webhooks`} className={styles.subtab}>
					{t("integrations.webhooks")}
				</NavLink>
				<NavLink to={`${base}/github`} className={styles.subtab}>
					{t("integrations.github")}
				</NavLink>
				<NavLink to={`${base}/import`} className={styles.subtab}>
					{t("integrations.import")}
				</NavLink>
				<NavLink to={`${base}/export`} className={styles.subtab}>
					{t("integrations.export")}
				</NavLink>
			</nav>
			<Outlet />
		</div>
	);
}
