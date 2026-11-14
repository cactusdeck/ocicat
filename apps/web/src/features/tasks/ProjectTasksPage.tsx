import type {
	ProjectDetailDTO,
	ViewConfig,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useMemo, useState } from "react";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { EmptyState } from "../common/states";
import { useCurrentProject } from "../projects/ProjectContext";
import { useShell } from "../shell/ShellContext";
import { FilterBar } from "../views/FilterBar";
import { rowLookups, useProjectScope } from "../views/TaskScope";
import { useViewState } from "../views/viewState";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { TaskSection } from "./TaskSection";
import styles from "./Tasks.module.css";

/** What the list shows when the address says nothing: every task, in the project's own order. */
const LIST_DEFAULTS: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
};

/** The project's home: its tasks grouped by status, and the way to add one. */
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
	const { isGuest } = useShell();
	const [creating, setCreating] = useState(false);
	const view = useViewState(LIST_DEFAULTS);
	const { config } = view;
	const { scope, ready } = useProjectScope(workspace, project);
	const lookups = useMemo(() => rowLookups(scope), [scope]);
	const counts = useTaskCounts(scope, config.filter, "status");
	const filtered =
		config.filter.conditions.length > 0 || config.filter.q !== undefined;
	const countOf = (statusId: string, fallback: number) =>
		counts.data?.groups.find((g) => g.key === statusId)?.count ??
		// Without filters the project detail already knows the totals.
		(filtered || counts.data ? undefined : fallback);
	const archived = project.archivedAt !== null;
	const canCreate = !isGuest && !archived;
	const statuses = scope.statuses;
	const empty = statuses.every((status) => status.taskCount === 0);
	const createButton = (
		<Button variant="primary" onClick={() => setCreating(true)}>
			<PlusIcon />
			{t("tasks.new")}
		</Button>
	);
	return (
		<div>
			{archived ? (
				<div className={styles.notice}>
					<Notice>{t("project.archivedNotice")}</Notice>
				</div>
			) : null}
			{canCreate ? <div className={styles.toolbar}>{createButton}</div> : null}
			{empty ? null : ready ? (
				<FilterBar scope={scope} view={view} counts={counts.data} />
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
			) : (
				<>
					{counts.data?.total === 0 && filtered ? (
						<div className={styles.emptyCard}>
							<EmptyState
								title={t("filter.noMatches.title")}
								description={t("filter.noMatches.description")}
								action={
									<Button size="sm" onClick={view.clear}>
										{t("filter.clear")}
									</Button>
								}
							/>
						</div>
					) : null}
					{statuses.map((status) => (
						<TaskSection
							key={status.id}
							scope={scope}
							config={config}
							status={status}
							count={countOf(status.id, status.taskCount)}
							lookups={lookups}
						/>
					))}
				</>
			)}
			{canCreate ? (
				<CreateTaskDialog
					open={creating}
					onOpenChange={setCreating}
					project={project}
				/>
			) : null}
		</div>
	);
}
