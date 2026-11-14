import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { useMemo, useRef } from "react";
import { useTaskCounts } from "../../api/search";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { useBoardMove } from "../board/moveCache";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { rowLookups, type Scope } from "../views/TaskScope";
import { buildGroups } from "./groups";
import { TaskGroup } from "./TaskGroup";
import styles from "./Tasks.module.css";
import { useListShortcuts } from "./useListShortcuts";
import { useRowKeys } from "./useRowKeys";

/** The first groups load as soon as they are drawn: they are above the fold on any screen. */
const EAGER_GROUPS = 3;

/**
 * The tasks of a scope as the view says: grouped by a field (a section each, from the server's
 * counts) or in a single list, filtered and sorted. Works in a project and, with no `scope.project`,
 * in a whole workspace. Arrow keys move between rows across groups. `onClear` clears the filter
 * when it leaves nothing to show.
 */
export function TaskList({
	scope,
	config,
	onClear,
	emptyState,
}: {
	scope: Scope;
	config: Pick<ViewConfig, "filter" | "sort" | "groupBy">;
	onClear(): void;
	/** What to say when nothing matches and the view is the page's own (not one the person narrowed). */
	emptyState?: React.ReactNode;
}) {
	const t = useT();
	const listRef = useRef<HTMLDivElement>(null);
	useRowKeys(listRef);
	useListShortcuts(listRef);
	const { filter, sort, groupBy } = config;
	const grouped = groupBy !== "none";
	const lookups = useMemo(() => rowLookups(scope), [scope]);
	// Ungrouped, the counts of any field give the same total.
	const counts = useTaskCounts(scope, filter, grouped ? groupBy : "status");
	const filtered = filter.conditions.length > 0 || filter.q !== undefined;
	const groups = useMemo(
		() =>
			grouped && counts.data
				? buildGroups(groupBy, counts.data.groups, scope, t, filtered)
				: [],
		[grouped, groupBy, counts.data, scope, t, filtered],
	);
	const view = { filter, sort };
	const mover = useBoardMove(scope, view);

	let body: React.ReactNode;
	if (counts.isError) {
		body = (
			<ErrorState
				message={t("tasks.loadError")}
				onRetry={() => counts.refetch()}
			/>
		);
	} else if (!counts.data) {
		body = (
			<div className={styles.barSkeleton} aria-hidden="true">
				<Skeleton width="60%" height={16} />
			</div>
		);
	} else if (counts.data.total === 0 && emptyState) {
		body = <div className={styles.emptyCard}>{emptyState}</div>;
	} else if (counts.data.total === 0 && filtered) {
		body = (
			<div className={styles.emptyCard}>
				<EmptyState
					title={t("filter.noMatches.title")}
					description={t("filter.noMatches.description")}
					action={
						<Button size="sm" onClick={onClear}>
							{t("filter.clear")}
						</Button>
					}
				/>
			</div>
		);
	} else if (!grouped) {
		body = (
			<TaskGroup
				scope={scope}
				config={view}
				group={null}
				lookups={lookups}
				eager
				count={counts.data.total}
				mover={mover}
			/>
		);
	} else {
		body = groups.map((group, i) => (
			<TaskGroup
				key={`${groupBy}:${group.id}`}
				scope={scope}
				config={view}
				group={group}
				lookups={lookups}
				eager={i < EAGER_GROUPS}
				mover={mover}
			/>
		));
	}
	return <div ref={listRef}>{body}</div>;
}
