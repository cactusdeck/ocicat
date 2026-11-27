import type { ProjectDTO, ViewDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useViews } from "../../api/views";
import { useExtensionLayouts } from "../../extensions/Slot";
import { useT } from "../../i18n";
import { projectDefaultsOf } from "../views/defaults";
import { layoutSegment, openableLayout, writeView } from "../views/viewState";
import styles from "./Projects.module.css";

/** How many shared views the sidebar lists before "Ver todas". */
const VISIBLE = 5;

/**
 * Where a saved view lives: its layout's page of the project (the list for an extension's layout
 * nobody brings here), with its config and its name in the address.
 */
function viewPath(
	slug: string,
	project: ProjectDTO,
	view: ViewDTO,
	brought: (layout: string) => boolean,
): string {
	const layout = openableLayout(view.config.layout, brought);
	const query = writeView(
		view.config,
		projectDefaultsOf(layout),
		new URLSearchParams({ view: view.id }),
	);
	return `/w/${slug}/p/${project.key}/${layoutSegment(layout)}?${query.toString()}`;
}

/**
 * The views shared with everyone who sees the open project, under its link in the sidebar: up to
 * five, and "Ver todas" lists the rest. Lazy: it needs the address codec, which the shell does not.
 */
export default function ProjectViewsNav({
	workspaceId,
	slug,
	project,
}: {
	workspaceId: string;
	slug: string;
	project: ProjectDTO;
}) {
	const t = useT();
	const [all, setAll] = useState(false);
	const [params] = useSearchParams();
	const views = useViews({ workspaceId, projectId: project.id });
	const layouts = useExtensionLayouts();
	const brought = (layout: string) => layouts.some((l) => l.layout === layout);
	const shared = (views.data ?? []).filter((v) => v.shared);
	if (shared.length === 0) return null;
	const shown = all ? shared : shared.slice(0, VISIBLE);
	return (
		<ul
			className={styles.viewList}
			aria-label={t("views.nav.label", { project: project.name })}
		>
			{shown.map((view) => (
				<li key={view.id}>
					<Link
						to={viewPath(slug, project, view, brought)}
						className={styles.viewLink}
						title={view.name}
						aria-current={params.get("view") === view.id ? "page" : undefined}
					>
						{view.name}
					</Link>
				</li>
			))}
			{shared.length > VISIBLE ? (
				<li>
					<button
						type="button"
						className={styles.viewMore}
						aria-expanded={all}
						onClick={() => setAll((open) => !open)}
					>
						{all
							? t("views.nav.fewer")
							: t("views.nav.all", { count: shared.length })}
					</button>
				</li>
			) : null}
		</ul>
	);
}
