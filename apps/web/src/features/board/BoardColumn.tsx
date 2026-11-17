import type { StatusDTO, ViewConfig } from "@cactusdeck/pulso-shared";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Button, colorVars } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import type { TaskLookups } from "../tasks/TaskRow";
import type { Scope } from "../views/TaskScope";
import styles from "./Board.module.css";
import { ColumnCards, DraggableCard, DropGap, useColumnDnd } from "./BoardDnd";
import { moveControl } from "./MoveMenu";
import type { BoardMover } from "./moveCache";

/**
 * Closer than this to the end of the column counts as "at the end": the next page comes before it
 * is reached, even when the wheel is spun faster than the answer arrives. Otherwise "Cargar más"
 * is on screen when the cards land above it and is pushed away (a layout shift).
 */
const LOOK_AHEAD = "800px";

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
}: {
	scope: Scope;
	config: Pick<ViewConfig, "filter" | "sort">;
	status: StatusDTO;
	count: number;
	/** Every live task of the column, with no filter: what the WIP limit counts. Null until known. */
	total: number | null;
	filtered: boolean;
	lookups: TaskLookups;
	mover: BoardMover;
}) {
	const t = useT();
	const bodyId = useId();
	const foldable = status.category === "canceled";
	const [open, setOpen] = useState(!foldable);
	const pages = useTaskSearch(
		scope,
		config,
		{ field: "status", key: status.id },
		{ enabled: open && count > 0 },
	);
	const tasks = pages.data?.pages.flatMap((page) => page.items) ?? [];
	const loadedPages = pages.data?.pages.length ?? 0;
	const dnd = useColumnDnd({ status, tasks, open, setOpen });
	const moreRef = useRef<HTMLButtonElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
	// The next page is asked for as the end of the column comes near; the button is there for
	// whoever cannot scroll (and for a browser without the observer).
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new page re-arms the observer
	useEffect(() => {
		const node = moreRef.current;
		if (!node || !hasNextPage || isFetchingNextPage) return;
		// The root is the column's own scroll box: against the window the column clips the
		// button, and the margin would do nothing.
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void fetchNextPage();
			},
			{ root: scrollRef.current, rootMargin: LOOK_AHEAD },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [hasNextPage, isFetchingNextPage, fetchNextPage, loadedPages]);

	const head = (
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
	return (
		<section
			ref={dnd.ref}
			{...dnd.props}
			id={`column-${status.id}`}
			className={styles.column}
			style={colorVars(status.color)}
			data-folded={!open || undefined}
			data-empty={(filtered && count === 0) || undefined}
		>
			<h2 className={styles.columnHead}>
				{foldable ? (
					<button
						type="button"
						className={styles.columnToggle}
						aria-expanded={open}
						aria-controls={bodyId}
						onClick={() => setOpen((v) => !v)}
					>
						{head}
					</button>
				) : (
					<span className={styles.columnToggle}>{head}</span>
				)}
			</h2>
			{open ? (
				<div id={bodyId} ref={scrollRef} className={styles.columnBody}>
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
						<p className={styles.columnEmpty}>{t("tasks.sectionEmpty")}</p>
					) : (
						<ColumnCards tasks={tasks}>
							<ul
								className={styles.cards}
								aria-label={t("tasks.group.list", { group: status.name })}
							>
								<DropGap statusId={status.id} afterTaskId={null} />
								{tasks.map((task) => (
									<Fragment key={task.id}>
										<DraggableCard
											task={task}
											lookups={lookups}
											move={moveControl(
												mover,
												scope.statuses,
												config.sort,
												task,
											)}
										/>
										<DropGap statusId={status.id} afterTaskId={task.id} />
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
				</div>
			) : null}
		</section>
	);
}
