import { Fragment, lazy, Suspense, useState } from "react";
import { NavLink, useMatch } from "react-router";
import { useProjects } from "../../api/projects";
import { useT } from "../../i18n";
import { Button, colorVars } from "../../ui";
import { PlusIcon, PROJECT_ICON_COMPONENTS } from "../../ui/icons";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import styles from "./Projects.module.css";

// The dialog (form, pickers, validation) is not needed until someone opens it.
const ProjectViewsNav = lazy(() => import("./ProjectViewsNav"));
const ProjectDialog = lazy(() =>
	import("./ProjectDialog").then((m) => ({ default: m.ProjectDialog })),
);

/** The "Proyectos" section of the sidebar: one link per active project, and "+" for whoever can create. */
export function ProjectNav() {
	const t = useT();
	const { workspace, canCreateProjects } = useShell();
	const projects = useProjects(workspace?.id);
	const openKey = useMatch("/w/:ws/p/:key/*")?.params.key;
	const [creating, setCreating] = useState(false);
	if (!workspace) return null;
	const list = projects.data ?? [];
	if (list.length === 0 && !canCreateProjects) return null;
	return (
		<div className={styles.navSection}>
			<div className={styles.navHead}>
				<span id="project-nav-title" className={styles.navTitle}>
					{t("shell.nav.projects")}
				</span>
				{canCreateProjects ? (
					<Button
						variant="ghost"
						size="sm"
						className={styles.navAdd}
						aria-label={t("projects.nav.add")}
						title={t("projects.nav.add")}
						onClick={() => setCreating(true)}
					>
						<PlusIcon size={14} />
					</Button>
				) : null}
			</div>
			<nav aria-labelledby="project-nav-title" className={styles.navList}>
				{list.map((project) => {
					const Glyph = PROJECT_ICON_COMPONENTS[project.icon];
					return (
						<Fragment key={project.id}>
							<NavLink
								to={`/w/${workspace.slug}/p/${project.key}`}
								className={shell.link}
								title={project.name}
							>
								<span
									className={styles.navIcon}
									style={colorVars(project.color)}
								>
									<Glyph />
								</span>
								<span className={shell.label}>{project.name}</span>
							</NavLink>
							{project.key === openKey ? (
								<Suspense fallback={null}>
									<ProjectViewsNav
										workspaceId={workspace.id}
										slug={workspace.slug}
										project={project}
									/>
								</Suspense>
							) : null}
						</Fragment>
					);
				})}
			</nav>
			{creating ? (
				<Suspense fallback={null}>
					<ProjectDialog open={creating} onOpenChange={setCreating} />
				</Suspense>
			) : null}
		</div>
	);
}
