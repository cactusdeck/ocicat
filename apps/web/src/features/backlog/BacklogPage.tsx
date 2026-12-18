import { useDndMonitor } from "@dnd-kit/core";
import type {
	CycleDTO,
	ProjectDetailDTO,
	TaskSummaryDTO,
	WorkspaceDTO,
} from "@ocicat/shared";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { observerRoot } from "../common/scrollParent";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useRowWindow } from "../common/useRowWindow";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { PeekProvider } from "../tasks/PeekProvider";
import type { TaskLookups } from "../tasks/TaskRow";
import taskStyles from "../tasks/Tasks.module.css";
import { useListShortcuts } from "../tasks/useListShortcuts";
import { rowLookups, useProjectScope } from "../views/TaskScope";
import styles from "./Backlog.module.css";
import { BacklogDnd } from "./BacklogDnd";
import { BacklogRow } from "./BacklogRow";
import { flat } from "./backlogCache";
import { backlogConfig, destinations } from "./backlogModel";
import { CyclesPanel } from "./CyclesPanel";
import { useBacklogActions } from "./useBacklogActions";
import { useKeepRowFocus } from "./useKeepRowFocus";

/**
 * How far below the screen the end of the loaded rows may be when the next page is asked for: about
 * 60 rows, so a fast scroll seldom reaches the room of the rows still to come before the page arrives.
 */
const LOOK_AHEAD_PX = 2400;
/**
 * And how far above it: past the end of the loaded rows (a fast scroll, or a jump to the end, into
 * the room kept for the rest) the next page is asked for too, until the screen is reached.
 */
const BEHIND_PX = 10_000_000;

/** The "Backlog" tab: the open tasks that are in no running or next cycle, in the project's order. */
export default function BacklogPage() {
	const project = useCurrentProject();
	const { workspace } = useShell();
	return workspace ? <Backlog workspace={workspace} project={project} /> : null;
}

function Backlog({
	workspace,
	project,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
}) {
	const t = useT();
	const rights = useProjectRights(project);
	const { scope } = useProjectScope(workspace, project);
	const pages = useTaskSearch(scope, backlogConfig(project));
	const tasks = useMemo(() => flat(pages.data), [pages.data]);
	const total = pages.data?.pages[0]?.total ?? 0;
	const actions = useBacklogActions(scope);
	const lookups = useMemo(() => rowLookups(scope), [scope]);
	const targets = useMemo(
		() => (project.cyclesEnabled ? destinations(scope.cycles ?? []) : []),
		[project.cyclesEnabled, scope.cycles],
	);
	// One callback for every row for the life of the page, so no row is redrawn when `actions` is.
	const toCycle = useRef(actions.toCycle);
	useLayoutEffect(() => {
		toCycle.current = actions.toCycle;
	});
	const onCycle = useCallback(
		(task: TaskSummaryDTO, cycle: CycleDTO) =>
			toCycle.current(task, cycle, "trigger"),
		[],
	);
	const listRef = useRef<HTMLElement>(null);
	const endRef = useRef<HTMLDivElement>(null);
	useListShortcuts(listRef);
	useKeepRowFocus(listRef, tasks.map((task) => task.id).join(","));
	useDocumentTitle(`${t("backlog.title")} · ${project.name}`, workspace.name);

	// The next page is asked for as the end of the loaded rows comes near; the button is for whoever
	// cannot scroll. The rows still to come keep their room below the loaded ones, so a page that
	// arrives while the end is on screen fills that room and nothing on screen moves.
	const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
	const loaded = pages.data?.pages.length ?? 0;
	const coming = hasNextPage ? Math.max(0, total - tasks.length) : 0;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new page re-arms the observer
	useEffect(() => {
		const node = endRef.current;
		if (!node || !hasNextPage || isFetchingNextPage) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void fetchNextPage();
			},
			{
				root: observerRoot(node),
				rootMargin: `${BEHIND_PX}px 0px ${LOOK_AHEAD_PX}px 0px`,
			},
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [hasNextPage, isFetchingNextPage, fetchNextPage, loaded]);

	const archived = project.archivedAt !== null;
	let body: React.ReactNode;
	if (pages.isError) {
		body = (
			<ErrorState
				message={t("tasks.loadError")}
				onRetry={() => pages.refetch()}
			/>
		);
	} else if (!pages.data) {
		body = (
			<div className={taskStyles.barSkeleton} aria-hidden="true">
				<Skeleton width="60%" height={16} />
			</div>
		);
	} else if (tasks.length === 0) {
		body = (
			<div className={taskStyles.emptyCard}>
				<EmptyState
					title={t("backlog.empty.title")}
					description={t("backlog.empty.description")}
				/>
			</div>
		);
	} else {
		body = (
			<section ref={listRef} aria-label={t("backlog.section")}>
				<BacklogList
					tasks={tasks}
					lookups={lookups}
					cycles={targets}
					canMove={actions.canMove}
					pendingIds={actions.pendingIds}
					onCycle={onCycle}
					coming={coming}
					endRef={hasNextPage ? endRef : undefined}
				/>
				{hasNextPage ? (
					<div className={styles.more}>
						<Button
							size="sm"
							loading={isFetchingNextPage}
							onClick={() => {
								void fetchNextPage();
							}}
						>
							{t("tasks.loadMore")}
						</Button>
					</div>
				) : null}
			</section>
		);
	}

	return (
		<PeekProvider>
			{archived ? (
				<div className={taskStyles.notice}>
					<Notice>{t("project.archivedNotice")}</Notice>
				</div>
			) : null}
			<BacklogDnd tasks={tasks} cycles={targets} actions={actions}>
				<div className={styles.page}>
					<div className={styles.main}>
						<div className={styles.head}>
							<h2 className={styles.title}>
								{t("backlog.title")}{" "}
								<span className={styles.count}>{pages.data ? total : ""}</span>
							</h2>
						</div>
						{body}
					</div>
					{project.cyclesEnabled ? (
						<CyclesPanel
							projectId={project.id}
							cycles={targets}
							canMove={actions.canMove}
							cyclesLink={
								!rights.write || archived
									? null
									: `/w/${workspace.slug}/p/${project.key}/cycles`
							}
						/>
					) : null}
				</div>
			</BacklogDnd>
		</PeekProvider>
	);
}

/**
 * The rows of the backlog. A long one draws only the rows near the screen (`useRowWindow`), and
 * always the one being dragged: dnd-kit redraws every drawn row when a row is lifted or dropped,
 * and a thousand of them would take longer than the 100 ms a move may take to show.
 */
function BacklogList({
	tasks,
	lookups,
	cycles,
	canMove,
	pendingIds,
	onCycle,
	coming,
	endRef,
}: {
	tasks: readonly TaskSummaryDTO[];
	lookups: TaskLookups;
	cycles: readonly CycleDTO[];
	canMove: boolean;
	pendingIds: ReadonlySet<string>;
	onCycle(task: TaskSummaryDTO, cycle: CycleDTO): void;
	/** Rows not loaded yet: their room is kept below the loaded ones. */
	coming: number;
	/** Marks the end of the loaded rows, for the observer that asks for the next page. */
	endRef?: React.RefObject<HTMLDivElement | null> | undefined;
}) {
	const t = useT();
	const listRef = useRef<HTMLUListElement>(null);
	const [dragging, setDragging] = useState<string | null>(null);
	useDndMonitor({
		onDragStart: ({ active }) => setDragging(String(active.id)),
		onDragEnd: () => setDragging(null),
		onDragCancel: () => setDragging(null),
	});
	const keep = useMemo(
		() =>
			dragging === null
				? null
				: tasks.findIndex((task) => task.id === dragging),
		[tasks, dragging],
	);
	const win = useRowWindow(listRef, tasks.length, keep, coming);
	// Rows left out make the list longer than what is drawn: each drawn one says its place.
	const windowed = win.end - win.start < tasks.length;
	return (
		<div className={styles.listBox}>
			<ul
				ref={listRef}
				className={styles.list}
				aria-label={t("backlog.list")}
				style={
					win.before > 0 || win.after > 0
						? { paddingTop: win.before, paddingBottom: win.after }
						: undefined
				}
			>
				{tasks.slice(win.start, win.end).map((task, index) => (
					<BacklogRow
						key={task.id}
						task={task}
						lookups={lookups}
						cycles={cycles}
						canMove={canMove}
						pending={pendingIds.has(task.id)}
						onCycle={onCycle}
						position={windowed ? win.start + index + 1 : undefined}
						size={windowed ? tasks.length : undefined}
					/>
				))}
			</ul>
			{endRef ? (
				<div
					ref={endRef}
					className={styles.loadedEnd}
					style={{ bottom: coming * win.stride }}
					aria-hidden="true"
				/>
			) : null}
		</div>
	);
}
