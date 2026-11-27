import { NavLink, Outlet } from "react-router";
import { useExtensionTabs } from "../../extensions/Slot";
import { useT } from "../../i18n";
import { useShell } from "../shell/ShellContext";
import styles from "./Settings.module.css";

/** The frame of every settings page: the heading and a row of sections. */
export default function SettingsLayout() {
	const t = useT();
	const { workspace, isAdmin, isGuest, asInstanceAdmin } = useShell();
	const base = workspace ? `/w/${workspace.slug}/settings` : null;
	const extensionTabs = useExtensionTabs("settingsTabs", base);
	const tabs = [
		...(base && isAdmin
			? [{ to: `${base}/workspace`, label: t("settings.nav.workspace") }]
			: []),
		...(base && !isGuest
			? [
					{ to: `${base}/members`, label: t("settings.nav.members") },
					{ to: `${base}/teams`, label: t("settings.nav.teams") },
					{ to: `${base}/labels`, label: t("settings.nav.labels") },
					// Tokens belong to a member: an installation admin just looking in has none.
					...(asInstanceAdmin
						? []
						: [{ to: `${base}/agents`, label: t("settings.nav.agents") }]),
				]
			: []),
		...(base && isAdmin
			? [{ to: `${base}/appearance`, label: t("appearance.title") }]
			: []),
		...(base && isAdmin
			? [{ to: `${base}/agent-members`, label: t("settings.nav.agentMembers") }]
			: []),
		...(base && isAdmin
			? [{ to: `${base}/invitations`, label: t("settings.nav.invitations") }]
			: []),
		...(base && isAdmin
			? [{ to: `${base}/integrations`, label: t("settings.nav.integrations") }]
			: []),
		// The extension's own: its pages decide who may do what.
		...extensionTabs,
		{ to: "/settings/profile", label: t("settings.nav.profile") },
	];
	return (
		<div className={styles.page}>
			<h1 className={styles.title} tabIndex={-1}>
				{t("settings.title")}
			</h1>
			<nav aria-label={t("settings.nav.label")} className={styles.tabs}>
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
