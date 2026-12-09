import { NavLink, Outlet } from "react-router";
import { useInstance } from "../../api/queries";
import { useExtensionTabs } from "../../extensions/Slot";
import { useT } from "../../i18n";
import styles from "../settings/Settings.module.css";
import admin from "./Admin.module.css";

/** Where "What's new" goes: the product's page. Only a link; this screen makes no request for it. */
const WHATS_NEW_URL = "https://cactusdeck.com/ocicat/";
/**
 * Where this program's source code is (AGPL-3.0, section 13: whoever uses it over a network is
 * offered its source). A modified copy points it at its own.
 */
export const SOURCE_CODE_URL = "https://github.com/cactusdeck/ocicat";

/** The frame of the installation screens: heading and a row of sections (same look as settings). */
export default function AdminLayout() {
	const t = useT();
	const version = useInstance().data?.version;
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
			<p className={admin.version}>
				{version ? <span>{t("admin.version", { version })}</span> : null}
				<a href={WHATS_NEW_URL} target="_blank" rel="noopener noreferrer">
					{t("admin.whatsNew")}
				</a>
				<a href={SOURCE_CODE_URL} target="_blank" rel="noopener noreferrer">
					{t("admin.sourceCode")}
				</a>
			</p>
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
