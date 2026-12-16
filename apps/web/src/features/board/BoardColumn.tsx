import type { StatusDTO, TaskSummaryDTO, ViewConfig } from "@ocicat/shared";
import {
	Fragment,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Button, colorVars } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import type { TaskLookups } from "../tasks/TaskRow";
import type { Scope } from "../views/TaskScope";
import styles from "./Board.module.css";
import {
	ColumnCards,
	DraggableCard,
	DropGap,
	useColumnDnd,
	useColumnDrag,
} from "./BoardDnd";
import { ColumnHeading } from "./ColumnHeading";
import { liveMoveControl, type MoveControl, moveControl } from "./MoveMenu";
import type { BoardMover, ColumnField } from "./moveCache";

/**
 * Closer than this to the end of the column counts as "at the end": the next page comes before it
 * is reached, even when the wheel is spun faster than the answer arrives. Otherwise "Cargar más"
 * is on screen when the cards land above it and is pushed away (a layout shift).
 */
export const LOOK_AHEAD = "800px";

/**
 * "n / limit" of a column with a WIP limit, and "Límite superado" in words once n passes it: the
 * colour only backs the text up. Read as one phrase by screen readers.
 */
function WipBadge({ total, limit }: { total: number; limit: number }) {
	const t = useT();
	const over = total > limit;
	return (
		<span
			role="img"
			className={styles.wip}
			data-over={over || undefined}
			aria-label={t(over ? "board.wip.labelOver" : "board.wip.label", {
				count: total,
				limit,
			})}
		>
			<span aria-hidden="true">
				{total} / {limit}
			</span>
			{over ? (
				<span className={styles.wipOver} aria-hidden="true">
					{t("board.wip.over")}
				</span>
			) : null}
		</span>
	);
}

/** What a column's heading says: its name, its count (with the filter on) and its WIP limit. */
export function ColumnTitle({
	status,
	count,
	total,
	filtered,
	foldable,
}: {
	status: StatusDTO;
	count: number;
	total: number | null;
	filtered: boolean;
	foldable: boolean;
}) {
	return (
		<>
			{foldable ? <ChevronDownIcon size={14} /> : null}
			<span className={styles.dot} aria-hidden="true" />
			<span className={styles.columnName}>{status.name}</span>{" "}
			{status.wipLimit !== null && total !== null && !filtered ? null : (
				<span className={styles.count}>{count}</span>
			)}
			{status.wipLimit !== null && total !== null ? (
				<WipBadge total={total} limit={status.wipLimit} />
			) : null}
		</>
	);
}

/** The pages of one column's (or cell's) search. */
type Pages = ReturnType<typeof useTaskSearch>;

/**
 * The cards of a column, or of a cell of a lane, 50 at a time: placeholders while the first page
 * comes, the error with a retry, the cards with the places a dragged card can land, and the next
 * page asked for as the end comes near (`root` is the box that scrolls).
 */
export function CardList({
	pages,
	tasks,
	count,
	statusId,
	laneKey,
	group,
	lookups,
	moveOf,
	root,
	emptyText,
}: {
	pages: Pages;
	tasks: readonly TaskSummaryDTO[];
	count: number;
	statusId: string;
	laneKey?: string | null;
	/** How the list is named: "Tareas de {group}". */
	group: string;
	lookups: TaskLookups;
	moveOf(task: TaskSummaryDTO): MoveControl | undefined;
	root: RefObject<HTMLElement | null>;
	/** Say "nothing here" when it is empty (a column does; a cell stays quiet). */
	emptyText: boolean;
}) {
	const t = useT();
	const moreRef = useRef<HTMLButtonElement>(null);
	// The cards keep the "Mover" menu of the draw that made them; its callbacks ask for this one.
	const latestMoveOf = useRef(moveOf);
	latestMoveOf.current = moveOf;
	const loadedPages = pages.data?.pages.length ?? 0;
	const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
	// The next page is asked for as the end of the column comes near; the button is there for
	// whoever cannot scroll (and for a browser without the observer).
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new page re-arms the observer
	useEffect(() => {
		const node = moreRef.current;
		if (!node || !hasNextPage || isFetchingNextPage) return;
		// The root is the box that scrolls: against the window the column clips the button, and
		// the margin would do nothing.
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void fetchNextPage();
			},
			{ root: root.current, rootMargin: LOOK_AHEAD },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [hasNextPage, isFetchingNextPage, fetchNextPage, loadedPages, root]);
	const withLane = laneKey === undefined ? {} : { laneKey };
	return (
		<>
			{pages.isError ? (
				<ErrorState
					message={t("tasks.loadError")}
					onRetry={() => pages.refetch()}
				/>
			) : pages.data === undefined && count > 0 ? (
				<ul className={styles.cards} aria-busy="true">
					{Array.from({ length: Math.min(count, 3) || 1 }, (_, n) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
						<li key={n} className={styles.cardPlaceholder}>
							<Skeleton width="70%" height={14} />
						</li>
					))}
				</ul>
			) : tasks.length === 0 ? (
				emptyText ? (
					<p className={styles.columnEmpty}>{t("tasks.sectionEmpty")}</p>
				) : null
			) : (
				<ColumnCards tasks={tasks}>
					<ul
						className={styles.cards}
						aria-label={t("tasks.group.list", { group })}
					>
						<DropGap statusId={statusId} {...withLane} afterTaskId={null} />
						{tasks.map((task) => (
							<Fragment key={task.id}>
								<DraggableCard
									task={task}
									lookups={lookups}
									move={liveMoveControl(moveOf(task), task, latestMoveOf)}
									columnKey={statusId}
									{...withLane}
								/>
								<DropGap
									statusId={statusId}
									{...withLane}
									afterTaskId={task.id}
								/>
							</Fragment>
						))}
					</ul>
				</ColumnCards>
			)}
			{pages.hasNextPage ? (
				<div className={styles.more}>
					<Button
						ref={moreRef}
						size="sm"
						loading={pages.isFetchingNextPage}
						onClick={() => {
							void pages.fetchNextPage();
						}}
					>
						{t("tasks.loadMore")}
					</Button>
				</div>
			) : null}
		</>
	);
}

/**
 * One status of the board: its name, color and count (from the server, with the filter on), and
 * its cards 50 at a time in the view's order. A canceled column starts folded into a strip and
 * asks for nothing until it is opened. With a filter, a column with nothing to show stays, dimmed.
 */
export function BoardColumn({
	scope,
	config,
	status,
	count,
	total,
	filtered,
	lookups,
	mover,
	columnField = "status",
	statuses = scope.statuses,
}: {
	scope: Scope;
	config: Pick<ViewConfig, "filter" | "sort">;
	/** The column: a status, or on the workspace's board a category (see `columnField`). */
	status: StatusDTO;
	count: number;
	/** Every live task of the column, with no filter: what the WIP limit counts. Null until known. */
	total: number | null;
	filtered: boolean;
	lookups: TaskLookups;
	mover: BoardMover;
	/** What the board's columns are: statuses, or the categories of the workspace's board. */
	columnField?: ColumnField;
	/** Every column of the board, for the "Mover" menu. */
	statuses?: readonly StatusDTO[];
}) {
	const bodyId = useId();
	const foldable = status.category === "canceled";
	const [open, setOpen] = useState(!foldable);
	const pages = useTaskSearch(
		scope,
		config,
		{ field: columnField, key: status.id },
		{ enabled: open && count > 0 },
	);
	const tasks = pages.data?.pages.flatMap((page) => page.items) ?? [];
	const dnd = useColumnDnd({ status, tasks, open, setOpen });
	const drag = useColumnDrag(status.id);
	const scrollRef = useRef<HTMLDivElement>(null);

	const head = (
		<ColumnTitle
			status={status}
			count={count}
			total={total}
			filtered={filtered}
			foldable={foldable}
		/>
	);
	return (
		<section
			ref={dnd.ref}
			{...dnd.props}
			id={`column-${status.id}`}
			className={styles.column}
			style={colorVars(status.color)}
			data-folded={!open || undefined}
			data-empty={(filtered && count === 0) || undefined}
			data-column-dragging={drag.dragging || undefined}
			data-column-drop={drag.drop}
		>
			<ColumnHeading
				status={status}
				title={head}
				foldable={foldable}
				open={open}
				onToggle={() => setOpen((v) => !v)}
				controls={bodyId}
				drag={drag}
			/>
			{open ? (
				<div id={bodyId} ref={scrollRef} className={styles.columnBody}>
					<CardList
						pages={pages}
						tasks={tasks}
						count={count}
						statusId={status.id}
						group={status.name}
						lookups={lookups}
						moveOf={(task) => moveControl(mover, statuses, config.sort, task)}
						root={scrollRef}
						emptyText
					/>
				</div>
			) : null}
		</section>
	);
}
