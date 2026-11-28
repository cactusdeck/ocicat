import type {
	CycleDTO,
	ProjectDetailDTO,
	TaskFilter,
	ViewConfig,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useCycle, useCycles } from "../../api/cycles";
import { useTaskCounts } from "../../api/search";
import { todayISO } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import { Button } from "../../ui";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { FOCUS_HEADING_STATE } from "../common/useFocusHeadingOnArrival";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import NotFound from "../shell/NotFound";
import { useShell } from "../shell/ShellContext";
import { PeekProvider } from "../tasks/PeekProvider";
import { TaskList } from "../tasks/TaskList";
import { FilterBar } from "../views/FilterBar";
import { useProjectScope } from "../views/TaskScope";
import { ViewOptions } from "../views/ViewOptions";
import { useViewState } from "../views/viewState";
import { CycleDialogs, triggerOf, useCycleDialogs } from "./CycleDialogs";
import { CycleProgress } from "./CycleProgress";
import styles from "./Cycles.module.css";
import { CycleSummaryLine } from "./CyclesPage";
import { cycleDates, cycleLabel, timing } from "./cycleModel";

/** The tasks of one cycle, in a plain list: the cycle itself is the filter, the rest is the person's. */
const CYCLE_DEFAULTS: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "none",
};

/** `/cycles/:number`: the progress of a cycle and the project's list narrowed to its tasks. */
export default function CycleDetailPage() {
	const project = useCurrentProject();
	const { workspace } = useShell();
	return workspace ? (
		<CycleDetail workspace={workspace} project={project} />
	) : null;
}

function CycleDetail({
	workspace,
	project,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
}) {
	const t = useT();
	const { number } = useParams();
	const cycles = useCycles(project.id);
	const cycle = cycles.data?.find((c) => String(c.number) === number);
	if (cycles.isError) {
		return (
			<ErrorState
				message={t("cycles.loadError")}
				onRetry={() => cycles.refetch()}
			/>
		);
	}
	if (!cycles.data) return <Skeleton width="40%" height={24} />;
	if (!cycle) return <NotFound />;
	return (
		<CycleView
			workspace={workspace}
			project={project}
			cycle={cycle}
			cycles={cycles.data}
		/>
	);
}

function CycleView({
	workspace,
	project,
	cycle,
	cycles,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
	cycle: CycleDTO;
	cycles: readonly CycleDTO[];
}) {
	const t = useT();
	const { locale } = useLocale();
	const navigate = useNavigate();
	const rights = useProjectRights(project);
	const name = cycleLabel(cycle, t);
	const base = `/w/${workspace.slug}/p/${project.key}`;
	const controls = useCycleDialogs();
	const detail = useCycle(project.id, cycle.id);
	useDocumentTitle(`${name} · ${project.name}`, workspace.name);
	const canWrite =
		rights.write && project.archivedAt === null && cycle.state !== "closed";

	const view = useViewState(CYCLE_DEFAULTS);
	const { scope, ready } = useProjectScope(workspace, project);
	// The cycle is fixed: whatever the address says about it is left out, and the list asks for this one.
	const own = useMemo<TaskFilter>(
		() => ({
			...view.config.filter,
			conditions: view.config.filter.conditions.filter(
				(c) => c.field !== "cycle",
			),
		}),
		[view.config.filter],
	);
	const config = useMemo<ViewConfig>(
		() => ({
			...view.config,
			filter: {
				...own,
				conditions: [
					{ field: "cycle", op: "is", values: [cycle.id] },
					...own.conditions,
				],
			},
		}),
		[view.config, own, cycle.id],
	);
	const counts = useTaskCounts(
		scope,
		config.filter,
		config.groupBy === "none" ? "status" : config.groupBy,
	);
	const note = timing(cycle, todayISO(), t, locale);

	return (
		<PeekProvider>
			<div className={styles.page}>
				<div className={styles.head}>
					<Link to={`${base}/cycles`} className={styles.back}>
						{t("cycles.back")}
					</Link>
					<div className={styles.row}>
						<h2 className={styles.title} tabIndex={-1}>
							{name}
						</h2>
						<span className={styles.meta}>{cycleDates(cycle, t, locale)}</span>
						{note ? <span className={styles.meta}>{note}</span> : null}
						<span className={styles.grow} />
						{canWrite ? (
							<span className={styles.actions}>
								<Button
									size="sm"
									onClick={(e) => controls.edit.openFor(cycle)(triggerOf(e))}
								>
									{t("cycles.edit.title")}
								</Button>
								<Button
									size="sm"
									onClick={(e) => controls.close.openFor(cycle)(triggerOf(e))}
								>
									{t("cycles.close.confirm")}
								</Button>
								<Button
									size="sm"
									variant="ghost"
									onClick={(e) => controls.remove.openFor(cycle)(triggerOf(e))}
								>
									{t("cycles.delete.confirm")}
								</Button>
							</span>
						) : null}
					</div>
				</div>
				{detail.data ? (
					<CycleProgress progress={detail.data.progress} name={name} />
				) : null}
				{cycle.summary ? <CycleSummaryLine summary={cycle.summary} /> : null}
				<div>
					<div className={styles.toolbar}>
						<ViewOptions scope={scope} view={view} />
					</div>
					{ready ? (
						<FilterBar
							scope={scope}
							view={{ ...view, config: { ...view.config, filter: own } }}
							exclude={["cycle"]}
							counts={counts.data}
							countsFailed={counts.isError}
							onRetryCounts={() => counts.refetch()}
						/>
					) : (
						<Skeleton width="50%" height={20} />
					)}
					{ready ? (
						<TaskList
							scope={scope}
							config={config}
							onClear={view.clear}
							emptyState={
								own.conditions.length === 0 && own.q === undefined ? (
									<EmptyState title={t("cycles.detail.empty")} />
								) : undefined
							}
						/>
					) : null}
				</div>
				<CycleDialogs
					project={project}
					cycles={cycles}
					controls={controls}
					onDeleted={() =>
						navigate(`${base}/cycles`, { state: FOCUS_HEADING_STATE })
					}
				/>
			</div>
		</PeekProvider>
	);
}
