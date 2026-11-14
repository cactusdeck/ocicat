import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import { Skeleton } from "../common/Skeleton";
import { EmptyState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import { PeekProvider } from "../tasks/PeekProvider";
import { TaskList } from "../tasks/TaskList";
import styles from "../tasks/Tasks.module.css";
import { FilterBar } from "../views/FilterBar";
import { ViewOptions } from "../views/ViewOptions";
import { ViewPicker } from "../views/ViewPicker";
import { useViewState } from "../views/viewState";
import { useWorkspaceScope } from "./useWorkspaceScope";

/**
 * A page of tasks across projects: the list (never a board: statuses are each project's own), the
 * filter bar, the saved views of the workspace and the "Vista" menu. Every row names its project and
 * opens the side panel. `defaults` must be a stable reference.
 */
export function WorkspaceTasks({
	kind,
	defaults,
}: {
	kind: "mine" | "all";
	defaults: ViewConfig;
}) {
	const t = useT();
	const { workspace } = useShell();
	const title = t(kind === "mine" ? "shell.nav.myTasks" : "shell.nav.allTasks");
	useDocumentTitle(title, workspace?.name);
	useFocusHeadingOnArrival();
	if (!workspace) return null;
	return (
		<div className={shell.page}>
			<h1 className={shell.pageTitle} tabIndex={-1}>
				{title}
			</h1>
			<Body kind={kind} defaults={defaults} />
		</div>
	);
}

function Body({
	kind,
	defaults,
}: {
	kind: "mine" | "all";
	defaults: ViewConfig;
}) {
	const t = useT();
	const { workspace } = useShell();
	const view = useViewState(defaults);
	const { config } = view;
	// `workspace` is set: the page returned early otherwise.
	const { scope, ready } = useWorkspaceScope(
		workspace as NonNullable<typeof workspace>,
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
