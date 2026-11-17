import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { lazy, Suspense, useEffect } from "react";
import { NavLink, useLocation } from "react-router";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import { workspacePage, writeLastLayout } from "../../storage/lastLayout";
import { Skeleton } from "../common/Skeleton";
import { EmptyState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import projectStyles from "../projects/ProjectLayout.module.css";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import { PeekProvider } from "../tasks/PeekProvider";
import { TaskList } from "../tasks/TaskList";
import styles from "../tasks/Tasks.module.css";
import { WORKSPACE_DEFAULTS, workspaceDefaultsOf } from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { ViewOptions } from "../views/ViewOptions";
import { ViewPicker } from "../views/ViewPicker";
import { useViewState } from "../views/viewState";
import { namesEpics, useWorkspaceScope } from "./useWorkspaceScope";
import { type WorkspacePageKind, workspacePagePath } from "./workspacePaths";

/** The board is its own chunk: drag and drop only loads when someone opens it. */
const WorkspaceBoard = lazy(() => import("./WorkspaceBoard"));

/**
 * A page of tasks across projects ("Mis tareas", "Todas las tareas"): its heading, the tabs Lista and
 * Tablero, and the list or the board (a column per category of status). Every row and card names its
 * project and opens the side panel. The browser remembers the last of the two used on each page.
 */
export function WorkspaceTasks({
	kind,
	layout = "list",
}: {
	kind: WorkspacePageKind;
	layout?: "list" | "board";
}) {
	const t = useT();
	const { workspace } = useShell();
	const { search } = useLocation();
	const title = t(kind === "mine" ? "shell.nav.myTasks" : "shell.nav.allTasks");
	useDocumentTitle(title, workspace?.name);
	useFocusHeadingOnArrival();
	const workspaceId = workspace?.id;
	useEffect(() => {
		if (workspaceId) writeLastLayout(workspacePage(workspaceId, kind), layout);
	}, [workspaceId, kind, layout]);
	if (!workspace) return null;
	return (
		<div className={shell.page}>
			<h1 className={shell.pageTitle} tabIndex={-1}>
				{title}
			</h1>
			<nav
				aria-label={t("workspaceTasks.tabs.label", { page: title })}
				className={projectStyles.tabs}
			>
				<NavLink
					to={{
						pathname: workspacePagePath(workspace.slug, kind, "list"),
						search,
					}}
					end
					className={projectStyles.tab}
				>
					{t("project.tabs.tasks")}
				</NavLink>
				<NavLink
					to={{
						pathname: workspacePagePath(workspace.slug, kind, "board"),
						search,
					}}
					className={projectStyles.tab}
				>
					{t("project.tabs.board")}
				</NavLink>
			</nav>
			{layout === "board" ? (
				<Suspense
					fallback={
						<div className={styles.barSkeleton} aria-hidden="true">
							<Skeleton width="50%" height={20} />
						</div>
					}
				>
					<WorkspaceBoard kind={kind} workspace={workspace} />
				</Suspense>
			) : (
				<ListBody kind={kind} defaults={WORKSPACE_DEFAULTS[kind]} />
			)}
		</div>
	);
}

function ListBody({
	kind,
	defaults,
}: {
	kind: WorkspacePageKind;
	defaults: ViewConfig;
}) {
	const t = useT();
	const { workspace } = useShell();
	const slug = workspace?.slug ?? "";
	const view = useViewState(defaults, {
		layoutPath: (layout) => workspacePagePath(slug, kind, layout),
		defaultsOf: workspaceDefaultsOf(kind),
	});
	const { config } = view;
	// `workspace` is set: the page returned early otherwise.
	const { scope, ready } = useWorkspaceScope(
		workspace as NonNullable<typeof workspace>,
		{ epics: namesEpics(config) },
	);
	// The same request the list makes (one cache entry): the totals the bar shows come from it.
	const counts = useTaskCounts(
		scope,
		config.filter,
		config.groupBy === "none" ? "status" : config.groupBy,
	);
	const filtered =
		config.filter.conditions.length > 0 || config.filter.q !== undefined;
	return (
		<PeekProvider>
			<div className={styles.toolbar}>
				<ViewPicker scope={scope} view={view} ready={ready} />
				<ViewOptions scope={scope} view={view} />
			</div>
			{ready ? (
				<FilterBar
					scope={scope}
					view={view}
					counts={counts.data}
					countsFailed={counts.isError}
					onRetryCounts={() => counts.refetch()}
				/>
			) : (
				<div className={styles.barSkeleton} aria-hidden="true">
					<Skeleton width="50%" height={20} />
				</div>
			)}
			{ready ? (
				<TaskList
					scope={scope}
					config={config}
					onClear={view.clear}
					emptyState={
						// Only the page's own view says "nothing here"; a narrowed one says "no matches".
						// "Mis tareas" with its filters cleared is an unfiltered view: the generic text.
						view.isDefault || !filtered ? (
							<EmptyState
								title={t(
									`workspaceTasks.${view.isDefault ? kind : "all"}.empty.title`,
								)}
								description={t(
									`workspaceTasks.${view.isDefault ? kind : "all"}.empty.description`,
								)}
							/>
						) : undefined
					}
				/>
			) : null}
		</PeekProvider>
	);
}
