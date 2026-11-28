import type { ProjectDetailDTO, WorkspaceDTO } from "@cactusdeck/pulso-shared";
import { useEffect, useState } from "react";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import { writeLastLayout } from "../../storage/lastLayout";
import { Button } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { EmptyState } from "../common/states";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { PROJECT_DEFAULTS } from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { useProjectScope } from "../views/TaskScope";
import { ViewOptions } from "../views/ViewOptions";
import { ViewPicker } from "../views/ViewPicker";
import { layoutSegment, useViewState } from "../views/viewState";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { PeekProvider } from "./PeekProvider";
import { TaskList } from "./TaskList";
import styles from "./Tasks.module.css";

const LIST_DEFAULTS = PROJECT_DEFAULTS.list;

/** The project's list: its tasks grouped and sorted as the address says, and the way to add one. */
export default function ProjectTasksPage() {
	const project = useCurrentProject();
	const { workspace } = useShell();
	return workspace ? (
		<ProjectTasks workspace={workspace} project={project} />
	) : null;
}

function ProjectTasks({
	workspace,
	project,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
}) {
	const t = useT();
	const rights = useProjectRights(project);
	const [creating, setCreating] = useState(false);
	const view = useViewState(LIST_DEFAULTS, {
		layoutPath: (layout) =>
			`/w/${workspace.slug}/p/${project.key}/${layoutSegment(layout)}`,
	});
	const { config } = view;
	const { scope, ready } = useProjectScope(workspace, project);
	// The same request the list makes (one cache entry): the totals the bar shows come from it.
	const counts = useTaskCounts(
		scope,
		config.filter,
		config.groupBy === "none" ? "status" : config.groupBy,
	);
	const archived = project.archivedAt !== null;
	const canCreate = rights.write && !archived;
	const empty = scope.statuses.every((status) => status.taskCount === 0);
	useEffect(() => writeLastLayout(project.id, "list"), [project.id]);
	const createButton = (
		<Button variant="primary" onClick={() => setCreating(true)}>
			<PlusIcon />
			{t("tasks.new")}
		</Button>
	);
	return (
		<PeekProvider>
			<div>
				{archived ? (
					<div className={styles.notice}>
						<Notice>{t("project.archivedNotice")}</Notice>
					</div>
				) : null}
				{empty && !canCreate ? null : (
					<div className={styles.toolbar}>
						{empty ? null : (
							<ViewPicker scope={scope} view={view} ready={ready} />
						)}
						{empty ? null : <ViewOptions scope={scope} view={view} />}
						{canCreate ? createButton : null}
					</div>
				)}
				{empty ? null : ready ? (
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
				{empty ? (
					<div className={styles.emptyCard}>
						<EmptyState
							title={t("tasks.empty.title")}
							description={t(
								canCreate ? "tasks.empty.create" : "tasks.empty.read",
							)}
						/>
					</div>
				) : ready ? (
					<TaskList scope={scope} config={config} onClear={view.clear} />
				) : null}
				{canCreate ? (
					<CreateTaskDialog
						open={creating}
						onOpenChange={setCreating}
						project={project}
					/>
				) : null}
			</div>
		</PeekProvider>
	);
}
