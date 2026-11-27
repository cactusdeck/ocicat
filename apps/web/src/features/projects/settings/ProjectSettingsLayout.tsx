import { NavLink, Outlet } from "react-router";
import { useT } from "../../../i18n";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import styles from "./ProjectSettings.module.css";

/**
 * The sections of a project's settings (General, Estados, Campos, Plantillas, Ciclos, Acceso,
 * Agentes, Compartir) and the page below them. Compartir is there only for who may share it; an
 * archived project keeps only Compartir, so its public link can still be seen and turned off.
 */
export default function ProjectSettingsLayout() {
	const t = useT();
	const { workspace, isGuest } = useShell();
	const project = useCurrentProject();
	if (!workspace) return null;
	const base = `/w/${workspace.slug}/p/${project.key}/settings`;
	return (
		<div>
			<nav aria-label={t("projectSettings.nav")} className={styles.subnav}>
				{project.archivedAt === null ? (
					<EditableSections base={base} isGuest={isGuest} />
				) : null}
				{/* The server's word (`project.share`), so a module's policy that widens it shows it too. */}
				{project.canShare ? (
					<NavLink to={`${base}/share`} className={styles.subtab}>
						{t("projectSettings.share")}
					</NavLink>
				) : null}
			</nav>
			<Outlet context={project} />
		</div>
	);
}

/** The sections that change the project: none of them for an archived one. */
function EditableSections({
	base,
	isGuest,
}: {
	base: string;
	isGuest: boolean;
}) {
	const t = useT();
	return (
		<>
			{isGuest ? null : (
				<>
					<NavLink end to={base} className={styles.subtab}>
						{t("projectSettings.general")}
					</NavLink>
					<NavLink to={`${base}/statuses`} className={styles.subtab}>
						{t("projectSettings.statuses")}
					</NavLink>
				</>
			)}
			<NavLink to={`${base}/fields`} className={styles.subtab}>
				{t("projectSettings.fields")}
			</NavLink>
			<NavLink to={`${base}/templates`} className={styles.subtab}>
				{t("projectSettings.templates")}
			</NavLink>
			<NavLink to={`${base}/cycles`} className={styles.subtab}>
				{t("projectSettings.cycles")}
			</NavLink>
			{isGuest ? null : (
				<>
					<NavLink to={`${base}/access`} className={styles.subtab}>
						{t("projectSettings.access")}
					</NavLink>
					<NavLink to={`${base}/agents`} className={styles.subtab}>
						{t("projectSettings.agents")}
					</NavLink>
				</>
			)}
		</>
	);
}
