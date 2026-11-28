import {
	type ProjectDetailDTO,
	type ProjectDTO,
	STATUS_CATEGORIES,
	type StatusDTO,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useQueries } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { projectDetailQuery } from "../../api/projects";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import styles from "../board/Board.module.css";
import { BoardColumn, ColumnTitle } from "../board/BoardColumn";
import { BoardDnd } from "../board/BoardDnd";
import { BoardLanes } from "../board/BoardLanes";
import { laneFieldOf, WORKSPACE_LANES } from "../board/lanes";
import { type CategoryColumns, useBoardMove } from "../board/moveCache";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { CATEGORY_COLOR } from "../tasks/groups";
import { PeekProvider } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import { useListShortcuts } from "../tasks/useListShortcuts";
import {
	WORKSPACE_BOARD_DEFAULTS,
	workspaceDefaultsOf,
} from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { rowLookups } from "../views/TaskScope";
import { ViewOptions } from "../views/ViewOptions";
import { ViewPicker } from "../views/ViewPicker";
import { useViewState } from "../views/viewState";
import { namesEpics, useWorkspaceScope } from "./useWorkspaceScope";
import { type WorkspacePageKind, workspacePagePath } from "./workspacePaths";

type DetailResult = { data: ProjectDetailDTO | undefined; isPending: boolean };

/**
 * What the board needs of each project's details: its statuses, and whether its cards stay put
 * (archived, or the person may not write there: `rights.write`).
 */
function mergeDetails(results: DetailResult[]) {
	const statuses = new Map<string, StatusDTO>();
	const closed = new Set<string>();
	for (const { data } of results) {
		if (!data) continue;
		if (data.archivedAt !== null || data.rights?.write === false)
			closed.add(data.id);
		for (const status of data.statuses) statuses.set(status.id, status);
	}
	return {
		statuses,
		closed,
		// A failed project only loses its statuses (its cards cannot move): the board does not wait.
		pending: results.some((r) => r.isPending),
	};
}

/**
 * The statuses of every project of the board (the same request and cache as each project's page):
 * a card shows its own status, and a move to a category shows the one its project will pick.
 */
function useProjectStatuses(
	workspaceId: string,
	projects: readonly ProjectDTO[],
) {
	return useQueries({
		queries: projects.map((p) => projectDetailQuery(workspaceId, p.key)),
		combine: mergeDetails,
	});
}

/**
 * The board of "Mis tareas" or "Todas las tareas": a column per category of status (canceled folded),
 * each card with its project and its status. A card dropped in another category takes the first
 * status of that category in its project (the server picks it); inside its category, in the manual
 * order, it takes a place next to a card of its own project. It can be split into lanes by person,
 * epic or project; a card never changes project here. Tasks of an archived project do not move.
 */
export default function WorkspaceBoard({
	kind,
	workspace,
}: {
	kind: WorkspacePageKind;
	workspace: WorkspaceDTO;
}) {
	const t = useT();
	const boardRef = useRef<HTMLElement>(null);
	useListShortcuts(boardRef);
	const view = useViewState(WORKSPACE_BOARD_DEFAULTS[kind], {
		layoutPath: (layout) => workspacePagePath(workspace.slug, kind, layout),
		defaultsOf: workspaceDefaultsOf(kind),
	});
	const { config } = view;
	const { scope, ready } = useWorkspaceScope(workspace, {
		epics: namesEpics(config),
	});
	const laneField = laneFieldOf(config.lanes, WORKSPACE_LANES);
	// One request for the filter bar and for every column's count.
	const counts = useTaskCounts(scope, config.filter, "statusCategory");
	// With lanes, one more: the tasks of each lane, per category.
	const laneCounts = useTaskCounts(
		scope,
		config.filter,
		laneField ?? "statusCategory",
		{ thenBy: "statusCategory", enabled: laneField !== undefined },
	);
	const details = useProjectStatuses(workspace.id, scope.projects);
	const columns = useMemo<StatusDTO[]>(
		() =>
			STATUS_CATEGORIES.map((category, i) => ({
				id: category,
				projectId: "",
				name: t(`statuses.category.${category}`),
				category,
				color: CATEGORY_COLOR[category],
				position: `a${i}`,
				taskCount: 0,
				wipLimit: null,
			})),
		[t],
	);
	const categories = useMemo<CategoryColumns>(
		() => ({
			columns,
			statuses: details.statuses,
			// The list of projects holds only the open ones; a detail can say it was archived since,
			// or that the person may not write there.
			open: new Set(
				scope.projects
					.filter((p) => p.archivedAt === null && !details.closed.has(p.id))
					.map((p) => p.id),
			),
		}),
		[columns, details.statuses, details.closed, scope.projects],
	);
	const mover = useBoardMove(scope, config, categories);
	const lookups = useMemo(
		() => ({ ...rowLookups(scope), statuses: details.statuses }),
		[scope, details.statuses],
	);
	const filtered =
		config.filter.conditions.length > 0 || config.filter.q !== undefined;

	let body: React.ReactNode;
	if (counts.isError || (laneField && laneCounts.isError)) {
		body = (
			<ErrorState
				message={t("tasks.loadError")}
				onRetry={() => {
					if (counts.isError) void counts.refetch();
					if (laneCounts.isError) void laneCounts.refetch();
				}}
			/>
		);
	} else if (
		!ready ||
		details.pending ||
		!counts.data ||
		(laneField && !laneCounts.data)
	) {
		body = (
			<div className={taskStyles.barSkeleton} aria-hidden="true">
				<Skeleton width="60%" height={16} />
			</div>
		);
	} else if (counts.data.scopeTotal === 0) {
		body = (
			<div className={taskStyles.emptyCard}>
				<EmptyState
					title={t(`workspaceTasks.${kind}.empty.title`)}
					description={t(`workspaceTasks.${kind}.empty.description`)}
				/>
			</div>
		);
	} else {
		const byCategory = new Map(counts.data.groups.map((g) => [g.key, g.count]));
		body =
			laneField && laneCounts.data ? (
				<BoardLanes
					scope={scope}
					columns={columns}
					columnField="statusCategory"
					config={config}
					field={laneField}
					laneCounts={laneCounts.data}
					columnHead={(column) => (
						<ColumnTitle
							status={column}
							count={byCategory.get(column.id) ?? 0}
							total={null}
							filtered={filtered}
							foldable={column.category === "canceled"}
						/>
					)}
					lookups={lookups}
					mover={mover}
					boardRef={boardRef}
				/>
			) : (
				<BoardDnd
					mover={mover}
					statuses={columns}
					sort={config.sort}
					lookups={lookups}
				>
					<section
						ref={boardRef}
						className={styles.board}
						aria-label={t("board.label")}
					>
						{columns.map((column) => (
							<BoardColumn
								key={column.id}
								scope={scope}
								config={config}
								status={column}
								count={byCategory.get(column.id) ?? 0}
								total={null}
								filtered={filtered}
								lookups={lookups}
								mover={mover}
								columnField="statusCategory"
								statuses={columns}
							/>
						))}
					</section>
				</BoardDnd>
			);
	}
	return (
		<PeekProvider>
			<div className={taskStyles.toolbar}>
				<ViewPicker scope={scope} view={view} ready={ready} />
				<ViewOptions
					scope={scope}
					view={view}
					grouping={false}
					lanes={WORKSPACE_LANES}
				/>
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
				<div className={taskStyles.barSkeleton} aria-hidden="true">
					<Skeleton width="50%" height={20} />
				</div>
			)}
			{body}
		</PeekProvider>
	);
}
