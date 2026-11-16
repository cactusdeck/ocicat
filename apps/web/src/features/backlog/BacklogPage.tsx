import type { ProjectDetailDTO, WorkspaceDTO } from "@cactusdeck/pulso-shared";
import { useEffect, useMemo, useRef } from "react";
import { useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useCurrentProject } from "../projects/ProjectContext";
import { useShell } from "../shell/ShellContext";
import { PeekProvider } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import { useListShortcuts } from "../tasks/useListShortcuts";
import { rowLookups, useProjectScope } from "../views/TaskScope";
import styles from "./Backlog.module.css";
import { BacklogDnd } from "./BacklogDnd";
import { BacklogRow } from "./BacklogRow";
import { flat } from "./backlogCache";
import { BACKLOG_CONFIG, destinations } from "./backlogModel";
import { CyclesPanel } from "./CyclesPanel";
import { useBacklogActions } from "./useBacklogActions";
import { useKeepRowFocus } from "./useKeepRowFocus";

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
	const { isGuest } = useShell();
	const { scope } = useProjectScope(workspace, project);
	const pages = useTaskSearch(scope, BACKLOG_CONFIG);
	const tasks = useMemo(() => flat(pages.data), [pages.data]);
	const total = pages.data?.pages[0]?.total ?? 0;
	const actions = useBacklogActions(scope, pages.hasNextPage);
	const lookups = useMemo(() => rowLookups(scope), [scope]);
	const targets = useMemo(
		() => (project.cyclesEnabled ? destinations(scope.cycles ?? []) : []),
		[project.cyclesEnabled, scope.cycles],
	);
	const listRef = useRef<HTMLElement>(null);
	const moreRef = useRef<HTMLButtonElement>(null);
	useListShortcuts(listRef);
	useKeepRowFocus(listRef, tasks.map((task) => task.id).join(","));
	useDocumentTitle(`${t("backlog.title")} · ${project.name}`, workspace.name);

	// The next page is asked for as the end of the list comes near; the button is for whoever cannot scroll.
	const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
	const loaded = pages.data?.pages.length ?? 0;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new page re-arms the observer
	useEffect(() => {
		const node = moreRef.current;
		if (!node || !hasNextPage || isFetchingNextPage) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void fetchNextPage();
			},
			{ rootMargin: "800px" },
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
				<ul className={styles.list} aria-label={t("backlog.list")}>
					{tasks.map((task) => (
						<BacklogRow
							key={task.id}
							task={task}
							lookups={lookups}
							cycles={targets}
							canMove={actions.canMove}
							pending={actions.pendingIds.has(task.id)}
							onCycle={(x, cycle) => actions.toCycle(x, cycle, "trigger")}
						/>
					))}
				</ul>
				{hasNextPage ? (
					<div className={styles.more}>
						<Button
							ref={moreRef}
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
								isGuest || archived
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
