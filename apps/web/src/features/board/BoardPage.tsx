import {
	EMPTY_FILTER,
	type ProjectDetailDTO,
	type WorkspaceDTO,
} from "@ocicat/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import { writeLastLayout } from "../../storage/lastLayout";
import { Button } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { CreateTaskDialog } from "../tasks/CreateTaskDialog";
import { PeekProvider } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import { useListShortcuts } from "../tasks/useListShortcuts";
import { PROJECT_DEFAULTS } from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { rowLookups, useProjectScope } from "../views/TaskScope";
import { ViewOptions } from "../views/ViewOptions";
import { ViewPicker } from "../views/ViewPicker";
import { layoutSegment, useViewState } from "../views/viewState";
import styles from "./Board.module.css";
import { BoardColumn, ColumnTitle } from "./BoardColumn";
import { BoardDnd } from "./BoardDnd";
import { BoardLanes } from "./BoardLanes";
import { backdropVars } from "./backdrop";
import { AddColumn } from "./ColumnHeading";
import { ColumnToolsProvider } from "./columnTools";
import { laneFieldOf, PROJECT_LANES } from "./lanes";
import { useBoardMove } from "./moveCache";

const BOARD_DEFAULTS = PROJECT_DEFAULTS.board;

/**
 * The project's board: a column per status, filtered and sorted as the address says, split into
 * swimlanes by person or epic when the view asks for them.
 */
export default function BoardPage() {
	const project = useCurrentProject();
	const { workspace } = useShell();
	return workspace ? <Board workspace={workspace} project={project} /> : null;
}

function Board({
	workspace,
	project,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
}) {
	const t = useT();
	const rights = useProjectRights(project);
	const [creating, setCreating] = useState(false);
	const boardRef = useRef<HTMLElement>(null);
	useListShortcuts(boardRef);
	const view = useViewState(BOARD_DEFAULTS, {
		layoutPath: (layout) =>
			`/w/${workspace.slug}/p/${project.key}/${layoutSegment(layout)}`,
	});
	const { config } = view;
	const { scope, ready } = useProjectScope(workspace, project);
	// A project's board has lanes by person or by epic (by project there would be one).
	const laneField = laneFieldOf(config.lanes);
	// One request for the filter bar and for every column's count.
	const counts = useTaskCounts(scope, config.filter, "status");
	// With lanes, one more: the tasks of each lane, per column.
	const laneCounts = useTaskCounts(
		scope,
		config.filter,
		laneField ?? "status",
		{
			thenBy: "status",
			enabled: laneField !== undefined,
		},
	);
	// The WIP number counts every task of the column, with no filter (the tasks that count for the flow).
	const limited = scope.statuses.some((status) => status.wipLimit !== null);
	const totals = useTaskCounts(scope, EMPTY_FILTER, "status", {
		enabled: limited,
	});
	const mover = useBoardMove(scope, config);
	const lookups = useMemo(() => rowLookups(scope), [scope]);
	const archived = project.archivedAt !== null;
	const background = project.background;
	const canCreate = rights.write && !archived;
	// Columns are managed on the board by whoever may manage the statuses (`project.manage`), as
	// the Statuses tab of the settings is.
	const manageColumns = rights.manage && !archived;
	const empty = scope.statuses.every((status) => status.taskCount === 0);
	const filtered =
		config.filter.conditions.length > 0 || config.filter.q !== undefined;
	useEffect(() => writeLastLayout(project.id, "board"), [project.id]);

	let body: React.ReactNode;
	if (empty) {
		body = (
			<div className={taskStyles.emptyCard}>
				<EmptyState
					title={t("tasks.empty.title")}
					description={t(canCreate ? "tasks.empty.create" : "tasks.empty.read")}
				/>
			</div>
		);
	} else if (counts.isError || (laneField && laneCounts.isError)) {
		body = (
			<ErrorState
				message={t("tasks.loadError")}
				onRetry={() => {
					if (counts.isError) void counts.refetch();
					if (laneCounts.isError) void laneCounts.refetch();
				}}
			/>
		);
	} else if (!ready || !counts.data || (laneField && !laneCounts.data)) {
		body = (
			<div className={taskStyles.barSkeleton} aria-hidden="true">
				<Skeleton width="60%" height={16} />
			</div>
		);
	} else {
		const byStatus = new Map(counts.data.groups.map((g) => [g.key, g.count]));
		// Null while the unfiltered counts are not there (loading or failed): the badge waits for them.
		const totalOf = totals.data
			? new Map(totals.data.groups.map((g) => [g.key, g.count]))
			: null;
		body =
			laneField && laneCounts.data ? (
				<BoardLanes
					scope={scope}
					config={config}
					field={laneField}
					laneCounts={laneCounts.data}
					columnHead={(status) => (
						<ColumnTitle
							status={status}
							count={byStatus.get(status.id) ?? 0}
							total={totalOf ? (totalOf.get(status.id) ?? 0) : null}
							filtered={filtered}
							foldable={status.category === "canceled"}
						/>
					)}
					lookups={lookups}
					mover={mover}
					boardRef={boardRef}
				/>
			) : (
				<BoardDnd
					mover={mover}
					statuses={scope.statuses}
					sort={config.sort}
					lookups={lookups}
				>
					<section
						ref={boardRef}
						className={styles.board}
						aria-label={t("board.label")}
					>
						{scope.statuses.map((status) => (
							<BoardColumn
								key={status.id}
								scope={scope}
								config={config}
								status={status}
								count={byStatus.get(status.id) ?? 0}
								total={totalOf ? (totalOf.get(status.id) ?? 0) : null}
								filtered={filtered}
								lookups={lookups}
								mover={mover}
							/>
						))}
						<AddColumn />
					</section>
				</BoardDnd>
			);
		if (manageColumns)
			body = (
				<ColumnToolsProvider projectId={project.id} statuses={scope.statuses}>
					{body}
				</ColumnToolsProvider>
			);
	}
	return (
		<PeekProvider>
			<div>
				{archived ? (
					<div className={taskStyles.notice}>
						<Notice>{t("project.archivedNotice")}</Notice>
					</div>
				) : null}
				{empty && !canCreate ? null : (
					<div className={taskStyles.toolbar}>
						{empty ? null : (
							<>
								<ViewPicker scope={scope} view={view} ready={ready} />
								<ViewOptions
									scope={scope}
									view={view}
									grouping={false}
									lanes={PROJECT_LANES}
								/>
							</>
						)}
						{canCreate ? (
							<Button variant="primary" onClick={() => setCreating(true)}>
								<PlusIcon />
								{t("tasks.new")}
							</Button>
						) : null}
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
					<div className={taskStyles.barSkeleton} aria-hidden="true">
						<Skeleton width="50%" height={20} />
					</div>
				)}
				{/* Always this box, so a background arriving or leaving does not remount the board. */}
				<div
					className={background ? styles.backdrop : undefined}
					data-board-background={background?.kind}
					style={background ? backdropVars(background) : undefined}
				>
					{body}
				</div>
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
