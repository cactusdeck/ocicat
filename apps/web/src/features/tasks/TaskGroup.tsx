import type { ViewConfig } from "@ocicat/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Button, colorVars } from "../../ui";
import { ChevronDownIcon, PROJECT_ICON_COMPONENTS } from "../../ui/icons";
import { moveControl } from "../board/MoveMenu";
import type { BoardMover } from "../board/moveCache";
import { Skeleton } from "../common/Skeleton";
import { observerRoot } from "../common/scrollParent";
import { ErrorState } from "../common/states";
import type { Scope } from "../views/TaskScope";
import type { GroupInfo } from "./groups";
import { type TaskLookups, TaskRow } from "./TaskRow";
import styles from "./Tasks.module.css";

/** Closer than this to the screen counts as "in view": the tasks arrive before they are scrolled to. */
const LOOK_AHEAD = "300px";

/**
 * One group of the list: a header that folds it (name and count) and its tasks, 50 at a time. The
 * tasks are asked for when the group is open and either `eager` (it is among the first) or it has
 * come near the screen; unfolding one always asks. Without a `group` the list is not grouped:
 * a single list with no header.
 */
export function TaskGroup({
	scope,
	config,
	group,
	lookups,
	eager,
	count,
	mover,
}: {
	scope: Scope;
	config: Pick<ViewConfig, "filter" | "sort">;
	group: GroupInfo | null;
	lookups: TaskLookups;
	eager: boolean;
	/** Only for a list without groups: how many tasks match (the server's count). */
	count?: number;
	/** Moves tasks between statuses from each row's menu. */
	mover: BoardMover;
}) {
	const t = useT();
	const bodyId = useId();
	const ref = useRef<HTMLElement>(null);
	const [open, setOpen] = useState(!group?.startsFolded);
	const [near, setNear] = useState(eager);
	useEffect(() => {
		const node = ref.current;
		if (near || !node) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) setNear(true);
			},
			{ root: observerRoot(node), rootMargin: LOOK_AHEAD },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [near]);
	const total = group?.count ?? count ?? 0;
	// Nothing to fetch for a group the counts say is empty.
	const pages = useTaskSearch(scope, config, group?.within, {
		enabled: open && near && total > 0,
	});
	const tasks = pages.data?.pages.flatMap((page) => page.items) ?? [];
	const name = group?.label ?? t("tasks.group.all");
	return (
		<section
			ref={ref}
			className={styles.section}
			style={group?.color ? colorVars(group.color) : undefined}
		>
			{group ? (
				<div className={styles.sectionHeadRow}>
					<h2 className={styles.sectionHead}>
						<button
							type="button"
							className={styles.sectionToggle}
							aria-expanded={open}
							aria-controls={bodyId}
							onClick={() => {
								if (!open) setNear(true);
								setOpen((v) => !v);
							}}
						>
							<ChevronDownIcon size={14} />
							{group.icon ? (
								<span className={styles.groupIcon} aria-hidden="true">
									{(() => {
										const Glyph = PROJECT_ICON_COMPONENTS[group.icon];
										return <Glyph size={14} />;
									})()}
								</span>
							) : group.color ? (
								<span className={styles.dot} aria-hidden="true" />
							) : null}
							<span className={styles.sectionName}>{group.label}</span>{" "}
							<span className={styles.count}>{group.count}</span>
						</button>
					</h2>
					{group.to ? (
						<Link
							to={group.to}
							className={styles.sectionLink}
							aria-label={
								group.linkLabel ??
								t("tasks.group.openProject", { project: group.label })
							}
						>
							{t("tasks.group.open")}
						</Link>
					) : null}
				</div>
			) : null}
			{open ? (
				<div id={bodyId}>
					{pages.isError ? (
						<ErrorState
							message={t("tasks.loadError")}
							onRetry={() => pages.refetch()}
						/>
					) : pages.data === undefined && total > 0 ? (
						<ul className={styles.list} aria-busy="true">
							{Array.from({ length: Math.min(total, 3) || 1 }, (_, n) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
								<li key={n} className={styles.rowPlaceholder}>
									<Skeleton width="60%" height={16} />
								</li>
							))}
						</ul>
					) : tasks.length === 0 ? (
						<p className={styles.sectionEmpty}>{t("tasks.sectionEmpty")}</p>
					) : (
						<ul
							className={styles.list}
							aria-label={
								group ? t("tasks.group.list", { group: group.label }) : name
							}
						>
							{tasks.map((task) => (
								<TaskRow
									key={task.id}
									task={task}
									lookups={lookups}
									move={moveControl(mover, scope.statuses, config.sort, task)}
								/>
							))}
						</ul>
					)}
					{pages.hasNextPage ? (
						<div className={styles.more}>
							<Button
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
