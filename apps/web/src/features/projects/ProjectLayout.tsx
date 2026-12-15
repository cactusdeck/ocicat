import { useId } from "react";
import {
	Navigate,
	NavLink,
	Outlet,
	useLocation,
	useParams,
} from "react-router";
import { ApiError } from "../../api/client";
import { useProject } from "../../api/projects";
import { useExtensionLayouts, useExtensionTabs } from "../../extensions/Slot";
import { useT } from "../../i18n";
import { useAnnounceHere } from "../../realtime/usePresence";
import { colorVars } from "../../ui";
import { PROJECT_ICON_COMPONENTS } from "../../ui/icons";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import { PresenceAvatars } from "../presence/PresenceAvatars";
import NotFound from "../shell/NotFound";
import { useShell } from "../shell/ShellContext";
import { FollowButton, FollowHint } from "../tasks/FollowButton";
import { ProjectExportMenu } from "./ProjectExportMenu";
import styles from "./ProjectLayout.module.css";
import projectStyles from "./Projects.module.css";
import { useProjectRights } from "./useProjectRights";

/** Mounted with the heading, so a page that asked for its heading (after a delete) finds it. */
function FocusHeadingOnArrival() {
	useFocusHeadingOnArrival();
	return null;
}

/**
 * The frame of every page of one project: its name, the tabs, and the page below (`<Outlet/>`, which
 * receives the project through `useCurrentProject`). A previous key in the URL is replaced by the
 * current one.
 */
export default function ProjectLayout() {
	const t = useT();
	const { workspace } = useShell();
	const { key } = useParams();
	const location = useLocation();
	const query = useProject(workspace?.id, key);
	const project = query.data;
	const rights = useProjectRights(project);
	const followHintId = useId();
	const extensionLayouts = useExtensionLayouts();
	// The tabs show once the key is the project's (see below).
	const extensionTabs = useExtensionTabs(
		"projectTabs",
		workspace && key ? `/w/${workspace.slug}/p/${key}` : null,
	);
	useDocumentTitle(project?.name, workspace?.name);
	useAnnounceHere(project ? [{ projectId: project.id }] : []);
	if (!workspace) return null;

	if (query.isError) {
		// No access and no such project look the same on purpose.
		if (query.error instanceof ApiError && query.error.status === 404) {
			return <NotFound />;
		}
		return (
			<div className={styles.page}>
				<ErrorState
					message={t("project.loadError")}
					onRetry={() => query.refetch()}
				/>
			</div>
		);
	}
	if (!project) {
		return (
			<div className={styles.page} aria-busy="true">
				<Skeleton width="40%" height={32} />
			</div>
		);
	}
	if (project.key !== key) {
		return (
			<Navigate
				to={{
					pathname: location.pathname.replace(
						/\/p\/[^/]+/,
						`/p/${project.key}`,
					),
					search: location.search,
				}}
				replace
			/>
		);
	}

	const base = `/w/${workspace.slug}/p/${project.key}`;
	// The tabs carry the view and the filters over, as the layout picker does (not an open panel).
	const carried = new URLSearchParams(location.search);
	carried.delete("peek");
	const search = carried.toString() ? `?${carried.toString()}` : "";
	const Glyph = PROJECT_ICON_COMPONENTS[project.icon];
	return (
		<div className={styles.page} data-page="project">
			<FocusHeadingOnArrival />
			<div className={styles.head}>
				<span className={projectStyles.tile} style={colorVars(project.color)}>
					<Glyph size={14} />
				</span>
				<h1 className={styles.title} tabIndex={-1}>
					{project.name}
				</h1>
				<span className={projectStyles.badgeKey}>{project.key}</span>
				<div className={styles.presence}>
					<PresenceAvatars
						scope={{ projectId: project.id }}
						projectId={project.id}
					/>
				</div>
				{/* Following is reading: guests and archived projects too. */}
				<FollowButton
					target={{
						type: "project",
						id: project.id,
						workspaceId: workspace.id,
					}}
					following={project.following}
					describedBy={followHintId}
				/>
				{/* Exporting is reading too: anyone who sees the project. */}
				<ProjectExportMenu projectId={project.id} />
			</div>
			<FollowHint
				id={followHintId}
				type="project"
				following={project.following}
				className={styles.followHint}
			/>
			<nav aria-label={t("project.tabs.label")} className={styles.tabs}>
				<NavLink
					to={{ pathname: `${base}/board`, search }}
					className={styles.tab}
				>
					{t("project.tabs.board")}
				</NavLink>
				<NavLink
					to={{ pathname: `${base}/list`, search }}
					className={styles.tab}
				>
					{t("project.tabs.tasks")}
				</NavLink>
				{/* An extension's layouts: views of the tasks, so the view and the filters travel too. */}
				{extensionLayouts.map(({ layout, label }) => (
					<NavLink
						key={layout}
						to={{ pathname: `${base}/view/${layout}`, search }}
						className={styles.tab}
					>
						{label}
					</NavLink>
				))}
				<NavLink to={`${base}/backlog`} className={styles.tab}>
					{t("project.tabs.backlog")}
				</NavLink>
				{/* The timeline filters through the address too: it keeps the filters, like the views. */}
				<NavLink
					to={{ pathname: `${base}/timeline`, search }}
					className={styles.tab}
				>
					{t("project.tabs.timeline")}
				</NavLink>
				{/* The calendar filters through the address too: it keeps the filters. */}
				<NavLink
					to={{ pathname: `${base}/calendar`, search }}
					className={styles.tab}
				>
					{t("project.tabs.calendar")}
				</NavLink>
				{project.cyclesEnabled ? (
					<NavLink to={`${base}/cycles`} className={styles.tab}>
						{t("project.tabs.cycles")}
					</NavLink>
				) : null}
				{extensionTabs.map((tab) => (
					<NavLink key={tab.to} to={tab.to} className={styles.tab}>
						{tab.label}
					</NavLink>
				))}
				{project.archivedAt === null && rights.manage ? (
					<NavLink to={`${base}/settings`} className={styles.tab}>
						{t("project.tabs.settings")}
					</NavLink>
				) : project.canShare ? (
					// Archived, or nothing else to manage: Compartir is left, so the public link can still be seen and turned off.
					<NavLink to={`${base}/settings/share`} className={styles.tab}>
						{t("project.tabs.settings")}
					</NavLink>
				) : null}
			</nav>
			<Outlet context={project} />
		</div>
	);
}
