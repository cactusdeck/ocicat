import type { StatusDTO, ViewConfig } from "@cactusdeck/pulso-shared";
import { useId, useState } from "react";
import { useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Button, colorVars } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import type { Scope } from "../views/TaskScope";
import { type TaskLookups, TaskRow } from "./TaskRow";
import styles from "./Tasks.module.css";

/** Done and canceled start folded: they are the long tail nobody scans, and they cost no request until opened. */
const startsFolded = (status: StatusDTO) =>
	status.category === "done" || status.category === "canceled";

/**
 * One status of the project: a header that folds it, and the tasks of the view in it, 50 at a time.
 * `count` is how many match (from the server); `undefined` while it is not known yet.
 */
export function TaskSection({
	scope,
	config,
	status,
	count,
	lookups,
}: {
	scope: Scope;
	config: Pick<ViewConfig, "filter" | "sort">;
	status: StatusDTO;
	count: number | undefined;
	lookups: TaskLookups;
}) {
	const t = useT();
	const bodyId = useId();
	const [open, setOpen] = useState(!startsFolded(status));
	const pages = useTaskSearch(
		scope,
		config,
		{ field: "status", key: status.id },
		{ enabled: open },
	);
	const tasks = pages.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<section className={styles.section} style={colorVars(status.color)}>
			<h2 className={styles.sectionHead}>
				<button
					type="button"
					className={styles.sectionToggle}
					aria-expanded={open}
					aria-controls={bodyId}
					onClick={() => setOpen((v) => !v)}
				>
					<ChevronDownIcon size={14} />
					<span className={styles.dot} aria-hidden="true" />
					<span className={styles.sectionName}>{status.name}</span>{" "}
					<span className={styles.count}>{count}</span>
				</button>
			</h2>
			{open ? (
				<div id={bodyId}>
					{pages.isError ? (
						<ErrorState
							message={t("tasks.loadError")}
							onRetry={() => pages.refetch()}
						/>
					) : pages.data === undefined ? (
						<ul className={styles.list} aria-busy="true">
							{Array.from({ length: Math.min(count ?? 1, 3) || 1 }, (_, n) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
								<li key={n} className={styles.row}>
									<Skeleton width="60%" height={16} />
								</li>
							))}
						</ul>
					) : tasks.length === 0 ? (
						<p className={styles.sectionEmpty}>{t("tasks.sectionEmpty")}</p>
					) : (
						<ul
							className={styles.list}
							aria-label={t("tasks.list", { status: status.name })}
						>
							{tasks.map((task) => (
								<TaskRow
									key={task.id}
									task={task}
									category={status.category}
									lookups={lookups}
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
