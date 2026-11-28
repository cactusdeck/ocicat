import type {
	ExternalDependencyDTO,
	ProjectDetailDTO,
	TaskSummaryDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useCallback, useMemo, useState } from "react";
import {
	dependencyError,
	useAddDependency,
	useDependencies,
} from "../../api/dependencies";
import { useAllTasks, useTaskCounts } from "../../api/search";
import { todayISO } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { announce } from "../common/announce";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useTargetDialog } from "../common/useTargetDialog";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import { rangeText, windowOf, yearOf } from "../roadmap/roadmapModel";
import { ButtonGroup } from "../roadmap/ScrollBox";
import { useShell } from "../shell/ShellContext";
import { PeekProvider, usePeekOpener } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import { usePendingTaskEdits } from "../tasks/usePendingTaskEdits";
import { PROJECT_DEFAULTS } from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { useProjectScope } from "../views/TaskScope";
import { useViewState } from "../views/viewState";
import { AddDependencyDialog } from "./AddDependencyDialog";
import { DependencyList, type Link } from "./DependencyLayer";
import { NoDatesTray } from "./NoDatesTray";
import styles from "./Timeline.module.css";
import { TimelineGrid } from "./TimelineGrid";
import {
	DAY_PX,
	dayAtX,
	newSpan,
	type Span,
	spanOf,
	TIMELINE_ZOOMS,
	type TimelineZoom,
	timelineRows,
} from "./timelineModel";

/** The most tasks the timeline draws at once; past it the person is told to filter. */
const MAX_TASKS = 2000;
/** The address and filters are the list's; the timeline always shows the project's order. */
const DEFAULTS = PROJECT_DEFAULTS.list;

/** A bar's dates: both are always sent, as the person sees them (the last to write wins). */
const spanPatch = (span: Span) => ({
	startDate: span.start,
	dueDate: span.end,
});

const ZOOM_LABEL = {
	week: "timeline.zoom.week",
	month: "roadmap.zoom.month",
	quarter: "roadmap.zoom.quarter",
} as const;

/**
 * `/p/:key/timeline`: the project's dated tasks as bars on a week, month or quarter scale, grouped
 * by epic, with the "blocks" dependencies between them as arrows and the undated tasks in a tray.
 * Filters come from the address, like the list and the board.
 */
export default function TimelinePage() {
	const project = useCurrentProject();
	const { workspace } = useShell();
	return workspace ? (
		<PeekProvider>
			<Timeline workspace={workspace} project={project} />
		</PeekProvider>
	) : null;
}

function Timeline({
	workspace,
	project,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const peek = usePeekOpener();
	const rights = useProjectRights(project);
	const view = useViewState(DEFAULTS);
	const { filter } = view.config;
	const { scope, ready } = useProjectScope(workspace, project);
	const counts = useTaskCounts(scope, filter, "status");
	const all = useAllTasks(scope, filter, MAX_TASKS);
	const deps = useDependencies(project.id);
	const addDependency = useAddDependency(project.id);
	const edits = usePendingTaskEdits(project.id, spanPatch);
	const dialog = useTargetDialog<TaskSummaryDTO>();
	const [zoom, setZoom] = useState<TimelineZoom>("week");
	const [offset, setOffset] = useState(0);
	const [placing, setPlacing] = useState<TaskSummaryDTO | null>(null);
	useDocumentTitle(`${t("timeline.title")} · ${project.name}`, workspace.name);

	const today = todayISO();
	const thisYear = yearOf(today);
	const win = useMemo(
		() => windowOf(zoom, today, offset),
		[zoom, today, offset],
	);
	const dayPx = DAY_PX[zoom];
	const canEdit = rights.write && project.archivedAt === null;

	// The dates being saved win over whatever a refresh brought in meanwhile.
	const { pending } = edits;
	const tasks = useMemo(
		() =>
			(all.data?.items ?? []).map((task) => {
				const span = pending.get(task.id);
				return span
					? { ...task, startDate: span.start, dueDate: span.end }
					: task;
			}),
		[all.data, pending],
	);
	const spans = useMemo(() => {
		const map = new Map<string, Span>();
		for (const task of tasks) {
			const span = spanOf(task);
			if (span) map.set(task.id, span);
		}
		return map;
	}, [tasks]);
	const spanOfTask = useCallback(
		(task: TaskSummaryDTO) => spans.get(task.id) ?? null,
		[spans],
	);
	const { rows, undated } = useMemo(
		() => timelineRows(tasks, scope.epics ?? []),
		[tasks, scope.epics],
	);

	const links = useMemo<Link[]>(() => {
		const byId = new Map(tasks.map((task) => [task.id, task]));
		const rowOf = new Map<string, number>();
		rows.forEach((row, i) => {
			if (row.task && spans.has(row.task.id)) rowOf.set(row.task.id, i);
		});
		const end = (id: string) => {
			const index = rowOf.get(id);
			const span = spans.get(id);
			return index === undefined || !span ? null : { index, span };
		};
		return (deps.data?.dependencies ?? []).flatMap((d) => {
			const from = byId.get(d.fromTaskId);
			const to = byId.get(d.toTaskId);
			// A task the filter left out is not on the timeline: neither is its arrow.
			if (!from || !to) return [];
			return [
				{
					id: d.id,
					fromRef: from.ref,
					toRef: to.ref,
					from: end(from.id),
					to: end(to.id),
				},
			];
		});
	}, [deps.data, tasks, rows, spans]);
	const external = useMemo(() => {
		const map = new Map<string, ExternalDependencyDTO[]>();
		for (const e of deps.data?.external ?? []) {
			const list = map.get(e.taskId);
			if (list) list.push(e);
			else map.set(e.taskId, [e]);
		}
		return map;
	}, [deps.data]);

	const rangeOf = useCallback(
		(span: Span) => {
			const text = rangeText(span.start, span.end, locale, thisYear);
			return text.kind === "sameMonth"
				? t("roadmap.range.sameMonth", text)
				: t("roadmap.range", text);
		},
		[locale, thisYear, t],
	);
	const { save } = edits;
	const onSave = useCallback(
		(task: TaskSummaryDTO, span: Span) => void save(task, span),
		[save],
	);
	const { mutateAsync: link } = addDependency;
	const onLink = useCallback(
		async (fromId: string, toId: string) => {
			const refOf = (id: string) =>
				all.data?.items.find((task) => task.id === id)?.ref ?? id;
			try {
				await link({ from: fromId, to: toId });
				announce(
					t("timeline.dependency.added", {
						from: refOf(fromId),
						to: refOf(toId),
					}),
				);
			} catch (error) {
				toast.show({ title: dependencyError(error, t), tone: "error" });
			}
		},
		[all.data, link, t, toast],
	);
	const schedule = useCallback(
		(task: TaskSummaryDTO, day: string) => {
			const span = newSpan(day);
			void save(task, span);
			announce(t("timeline.changed", { ref: task.ref, range: rangeOf(span) }));
		},
		[save, t, rangeOf],
	);
	const onPlace = useCallback(
		(task: TaskSummaryDTO, day: string) => {
			setPlacing(null);
			// The bar is drawn with the new dates at once; the grid moves the focus to it.
			schedule(task, day);
		},
		[schedule],
	);
	const onPlaceCancel = useCallback(
		(task: TaskSummaryDTO) => {
			setPlacing(null);
			announce(t("timeline.pickCanceled", { ref: task.ref }));
			document
				.querySelector<HTMLElement>(`[data-tray-task="${task.id}"]`)
				?.focus();
		},
		[t],
	);
	const onPick = useCallback(
		(task: TaskSummaryDTO) => {
			setPlacing(task);
			announce(t("timeline.picking", { ref: task.ref }));
		},
		[t],
	);
	const onDrop = useCallback(
		(task: TaskSummaryDTO, x: number, y: number) => {
			if (typeof document.elementFromPoint !== "function") return;
			const lanes = document
				.elementFromPoint(x, y)
				?.closest<HTMLElement>("[data-lanes]");
			if (!lanes) return;
			const left = lanes.getBoundingClientRect().left;
			schedule(task, dayAtX(win, x - left, dayPx));
		},
		[schedule, win, dayPx],
	);
	const open = useCallback(
		(ref: string, from: HTMLElement) => peek?.(ref, from),
		[peek],
	);
	const { openFor } = dialog;

	let body: React.ReactNode;
	if (all.isError || deps.isError) {
		body = (
			<ErrorState
				message={t("timeline.loadError")}
				onRetry={() => {
					if (all.isError) void all.refetch();
					if (deps.isError) void deps.refetch();
				}}
			/>
		);
	} else if (!all.data || !ready) {
		body = (
			<div className={taskStyles.barSkeleton} aria-hidden="true">
				<Skeleton width="60%" height={16} />
			</div>
		);
	} else {
		body = (
			<>
				{all.data.truncated ? (
					<div className={taskStyles.notice}>
						<Notice>{t("timeline.truncated", { count: MAX_TASKS })}</Notice>
					</div>
				) : null}
				{rows.length === 0 ? (
					<p className={styles.meta}>{t("timeline.empty")}</p>
				) : null}
				<TimelineGrid
					rows={rows}
					spanOf={spanOfTask}
					links={links}
					external={external}
					win={win}
					zoom={zoom}
					dayPx={dayPx}
					today={today}
					locale={locale}
					slug={workspace.slug}
					canEdit={canEdit}
					placing={placing}
					onPlace={onPlace}
					onPlaceCancel={onPlaceCancel}
					rangeOf={rangeOf}
					onSave={onSave}
					onLink={onLink}
					addDependency={openFor}
					noEpic={t("tasks.group.noEpic")}
				/>
				<DependencyList links={links} />
				<NoDatesTray
					tasks={undated}
					canEdit={canEdit}
					placingId={placing?.id ?? null}
					onPick={onPick}
					onDrop={onDrop}
					onOpen={open}
				/>
			</>
		);
	}

	return (
		<div>
			{project.archivedAt !== null ? (
				<div className={taskStyles.notice}>
					<Notice>{t("project.archivedNotice")}</Notice>
				</div>
			) : null}
			{canEdit ? <p className={styles.meta}>{t("timeline.help")}</p> : null}
			<div className={styles.toolbar}>
				<ButtonGroup label={t("roadmap.zoom")}>
					{TIMELINE_ZOOMS.map((z) => (
						<Button
							key={z}
							size="sm"
							variant={zoom === z ? "primary" : "secondary"}
							aria-pressed={zoom === z}
							onClick={() => {
								setZoom(z);
								setOffset(0);
							}}
						>
							{t(ZOOM_LABEL[z])}
						</Button>
					))}
				</ButtonGroup>
				<ButtonGroup label={t("roadmap.move")}>
					<Button size="sm" onClick={() => setOffset((o) => o - 1)}>
						{t("roadmap.move.prev")}
					</Button>
					<Button size="sm" onClick={() => setOffset(0)}>
						{t("roadmap.move.today")}
					</Button>
					<Button size="sm" onClick={() => setOffset((o) => o + 1)}>
						{t("roadmap.move.next")}
					</Button>
				</ButtonGroup>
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
			<AddDependencyDialog
				task={dialog.item}
				open={dialog.open}
				onOpenChange={dialog.dialogProps.onOpenChange}
				returnFocusTo={dialog.dialogProps.returnFocusTo}
				workspaceId={workspace.id}
				project={project}
			/>
		</div>
	);
}
