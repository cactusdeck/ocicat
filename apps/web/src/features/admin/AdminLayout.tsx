import { NavLink, Outlet } from "react-router";
import { useExtensionTabs } from "../../extensions/Slot";
import { useT } from "../../i18n";
import styles from "../settings/Settings.module.css";

/** The frame of the installation screens: heading and a row of sections (same look as settings). */
export default function AdminLayout() {
	const t = useT();
	const tabs = [
		{ to: "/admin/people", label: t("admin.people.title") },
		{ to: "/admin/workspaces", label: t("admin.workspaces.title") },
		{ to: "/admin/appearance", label: t("appearance.title") },
		{ to: "/admin/mail", label: t("admin.mail.title") },
		{ to: "/admin/license", label: t("admin.license.title") },
		...useExtensionTabs("adminTabs", "/admin"),
	];
	return (
		<div className={styles.page}>
			<h1 className={styles.title} tabIndex={-1}>
				{t("admin.title")}
			</h1>
			<nav aria-label={t("admin.nav.label")} className={styles.tabs}>
				{tabs.map((tab) => (
					<NavLink key={tab.to} to={tab.to} className={styles.tab}>
						{tab.label}
					</NavLink>
				))}
			</nav>
			<Outlet />
		</div>
	);
}
