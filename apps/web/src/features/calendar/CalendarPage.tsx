import type {
	ProjectDetailDTO,
	TaskSummaryDTO,
	WeekStart,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import {
	useCallback,
	useId,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Link, useSearchParams } from "react-router";
import { useWorkspaceTheme } from "../../api/queries";
import { useAllTasks, useSearchTotal, useTaskCounts } from "../../api/search";
import { useToday } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import { Button, type MenuSelectContext } from "../../ui";
import { announce } from "../common/announce";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import { ButtonGroup } from "../roadmap/ScrollBox";
import { useShell } from "../shell/ShellContext";
import { PeekProvider, usePeekOpener } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import { usePendingTaskEdits } from "../tasks/usePendingTaskEdits";
import { PROJECT_DEFAULTS } from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { useProjectScope } from "../views/TaskScope";
import { useViewState, writeView } from "../views/viewState";
import styles from "./Calendar.module.css";
import {
	CalendarDnd,
	type CardActions,
	DayCell,
	DayList,
	useDayNames,
} from "./CalendarGrid";
import {
	addMonths,
	byDay,
	monthGrid,
	monthOf,
	moveDue,
	noDueFilter,
	parseMonth,
} from "./calendarModel";
import { DueDialog } from "./DueDialog";

/** Read by `scripts/check-bundle.mjs`: this string must be in the page's chunk and never in the initial JavaScript. */
const CHUNK_MARKER = "pulso-calendar-page";

/** The most tasks the calendar draws at once, as the timeline; past it the person is told to filter. */
const MAX_TASKS = 2000;
/** The address and filters are the list's, as on the timeline. */
const DEFAULTS = PROJECT_DEFAULTS.list;
/** Under this width each day only says how many tasks it has; the chosen day's list shows below. */
const NARROW = "(max-width: 639px)";
/** The change a move sends is already a task's patch: the due date, and the start when it moves. */
const duePatch = (change: ReturnType<typeof moveDue>) => change;

/**
 * `/p/:key/calendar`: the month of the project's due dates. Six weeks that start on the workspace's
 * day; a card is dragged to another day, or moved from its menu with the keyboard. Filters come from
 * the address, like the list and the timeline; `?month=YYYY-MM` picks the month.
 */
export default function CalendarPage() {
	const project = useCurrentProject();
	const { workspace } = useShell();
	const theme = useWorkspaceTheme(workspace?.id);
	if (!workspace) return null;
	return (
		<PeekProvider>
			<div data-chunk={CHUNK_MARKER}>
				{theme.isPending ? (
					<div className={taskStyles.barSkeleton} aria-hidden="true">
						<Skeleton width="50%" height={20} />
					</div>
				) : (
					<Calendar
						workspace={workspace}
						project={project}
						weekStartsOn={theme.data?.weekStartsOn ?? 1}
					/>
				)}
			</div>
		</PeekProvider>
	);
}

const subscribeNarrow = (onChange: () => void) => {
	const query = window.matchMedia(NARROW);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
};
const isNarrow = () => window.matchMedia(NARROW).matches;

function Calendar({
	workspace,
	project,
	weekStartsOn,
}: {
	workspace: WorkspaceDTO;
	project: ProjectDetailDTO;
	weekStartsOn: WeekStart;
}) {
	const t = useT();
	const { locale } = useLocale();
	const names = useDayNames(locale);
	const peek = usePeekOpener();
	const rights = useProjectRights(project);
	const view = useViewState(DEFAULTS);
	const { filter } = view.config;
	const { scope, ready } = useProjectScope(workspace, project);
	const counts = useTaskCounts(scope, filter, "status");
	const [params, setParams] = useSearchParams();
	const today = useToday();
	const month = parseMonth(params.get("month")) ?? monthOf(today);
	const grid = useMemo(
		() => monthGrid(month, weekStartsOn),
		[month, weekStartsOn],
	);
	const all = useAllTasks(scope, filter, MAX_TASKS, {
		dueAfter: grid.first,
		dueBefore: grid.last,
	});
	const noDue = useMemo(() => noDueFilter(filter), [filter]);
	const undated = useSearchTotal(scope, noDue ?? filter, {
		enabled: noDue !== null,
	});
	const moves = usePendingTaskEdits(project.id, duePatch);
	const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
	const headingId = useId();
	/** The day whose list shows; it belongs to its month (Back, Forward or a link may change it). */
	const [chosen, setChosen] = useState<{ month: string; day: string } | null>(
		null,
	);
	const afterId = useId();
	const [dialogTask, setDialogTask] = useState<TaskSummaryDTO | null>(null);
	const dialogTrigger = useRef<HTMLElement | null>(null);
	/** The "+N más" that opened the day's list: closing it gives the focus back there. */
	const listOpener = useRef<HTMLElement | null>(null);
	const monthName = names.month(`${month}-01`);
	useDocumentTitle(`${t("calendar.title")} · ${project.name}`, workspace.name);

	const canEdit = rights.write && project.archivedAt === null;
	const thisMonth = monthOf(today);

	// The day being saved wins over whatever a refresh brought in meanwhile.
	const { pending, save } = moves;
	const days = useMemo(
		() =>
			byDay(
				(all.data?.items ?? []).map((task) => {
					const change = pending.get(task.id);
					return change ? { ...task, ...change } : task;
				}),
			),
		[all.data, pending],
	);

	const goTo = (next: string) => {
		setParams((prev) => {
			const out = new URLSearchParams(prev);
			out.set("month", next);
			return out;
		});
	};

	const move = useCallback(
		(task: TaskSummaryDTO, to: string) => {
			if (to === task.dueDate) return;
			const change = moveDue(task, to);
			void save(task, change);
			announce(
				change.startDate
					? t("calendar.movedWithStart", {
							ref: task.ref,
							day: names.day(to),
							start: names.day(change.startDate),
						})
					: t("calendar.moved", { ref: task.ref, day: names.day(to) }),
			);
		},
		[save, t, names],
	);

	const openDue = useCallback(
		(task: TaskSummaryDTO) => (context: MenuSelectContext) => {
			dialogTrigger.current = context.triggerRef.current;
			setDialogTask(task);
		},
		[],
	);
	const openTask = useCallback(
		(task: TaskSummaryDTO) => (context: MenuSelectContext) => {
			const from = context.triggerRef.current;
			if (peek && from) peek(task.ref, from);
		},
		[peek],
	);
	const actions = useMemo<CardActions | null>(
		() => (canEdit ? { openDue, openTask } : null),
		[canEdit, openDue, openTask],
	);

	/** Set by "+N más": the list, drawn below the grid, takes the focus on its heading. */
	const [focusList, setFocusList] = useState(false);
	// Another month, however it came (the buttons, Back, a link): no day's list stays open, and
	// none takes the focus when its month comes back.
	const [listMonth, setListMonth] = useState(month);
	if (listMonth !== month) {
		setListMonth(month);
		setChosen(null);
		setFocusList(false);
	}
	const openList = useCallback(
		(day: string, from: HTMLElement) => {
			listOpener.current = from;
			setChosen({ month, day });
			setFocusList(true);
		},
		[month],
	);
	const closeList = () => {
		setChosen(null);
		setFocusList(false);
		const back = listOpener.current;
		if (back?.isConnected) back.focus();
	};
	const choose = useCallback(
		(day: string) => {
			setChosen({ month, day });
			setFocusList(false);
		},
		[month],
	);

	// On a narrow screen a day is always chosen: today when it is in the month, else the 1st.
	const listDay =
		(chosen?.month === month ? chosen.day : null) ??
		(narrow ? (monthOf(today) === month ? today : `${month}-01`) : null);

	const weeks = useMemo(
		() =>
			Array.from({ length: 6 }, (_, w) => grid.days.slice(w * 7, w * 7 + 7)),
		[grid],
	);
	const loading = !all.data;

	const noDueCount = noDue && undated.data ? undated.data : 0;
	const noDueHref = noDue
		? (() => {
				const keep = new URLSearchParams(params);
				keep.delete("month");
				keep.delete("peek");
				const query = writeView(
					{ ...view.config, filter: noDue },
					DEFAULTS,
					keep,
				).toString();
				return `/w/${workspace.slug}/p/${project.key}/list${query ? `?${query}` : ""}`;
			})()
		: null;

	const noDueLink =
		noDueHref && noDueCount > 0 ? (
			<p className={styles.meta}>
				<Link to={noDueHref} className={styles.noDue}>
					{noDueCount === 1
						? t("calendar.noDueOne")
						: t("calendar.noDue", { count: noDueCount })}
				</Link>
			</p>
		) : null;

	let body: React.ReactNode;
	if (all.isError) {
		body = (
			<>
				<ErrorState
					message={t("calendar.loadError")}
					onRetry={() => void all.refetch()}
				/>
				{noDueLink}
			</>
		);
	} else {
		body = (
			<CalendarDnd names={names} onMove={move}>
				{all.data?.truncated ? (
					<div className={taskStyles.notice}>
						<Notice>{t("calendar.truncated", { count: MAX_TASKS })}</Notice>
					</div>
				) : null}
				{/* Up to 42 days of cards: a way past them to the day's list and the undated tasks. */}
				<a
					href={`#${afterId}`}
					className={styles.skip}
					onClick={(event) => {
						event.preventDefault();
						document.getElementById(afterId)?.focus();
					}}
				>
					{t("calendar.skip")}
				</a>
				<table
					className={styles.grid}
					aria-labelledby={headingId}
					aria-busy={loading || undefined}
					data-narrow={narrow || undefined}
				>
					<thead>
						<tr>
							{weeks[0]?.map((day) => (
								<th key={day} scope="col" abbr={names.weekdayLong(day)}>
									{names.weekday(day)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{weeks.map((week) => (
							<tr key={week[0]}>
								{week.map((day) => (
									<DayCell
										key={day}
										day={day}
										outside={monthOf(day) !== month}
										today={day === today}
										tasks={days.get(day)}
										narrow={narrow}
										chosen={day === listDay}
										names={names}
										slug={workspace.slug}
										actions={actions}
										onMore={openList}
										onChoose={choose}
									/>
								))}
							</tr>
						))}
					</tbody>
				</table>
				<div id={afterId} tabIndex={-1} className={styles.after}>
					{listDay !== null ? (
						<DayList
							key={listDay}
							day={listDay}
							tasks={days.get(listDay) ?? []}
							names={names}
							slug={workspace.slug}
							actions={actions}
							focus={focusList}
							onClose={narrow ? null : closeList}
						/>
					) : null}
					{noDueLink}
				</div>
			</CalendarDnd>
		);
	}

	return (
		<div>
			{project.archivedAt !== null ? (
				<div className={taskStyles.notice}>
					<Notice>{t("project.archivedNotice")}</Notice>
				</div>
			) : null}
			{canEdit ? <p className={styles.meta}>{t("calendar.help")}</p> : null}
			<div className={styles.toolbar}>
				<h2
					id={headingId}
					className={styles.month}
					tabIndex={-1}
					data-calendar-month=""
				>
					{monthName}
				</h2>
				<ButtonGroup label={t("calendar.move")}>
					<Button
						size="sm"
						aria-label={t("calendar.prev.label")}
						onClick={() => goTo(addMonths(month, -1))}
					>
						{t("calendar.prev")}
					</Button>
					<Button size="sm" onClick={() => goTo(thisMonth)}>
						{t("calendar.today")}
					</Button>
					<Button
						size="sm"
						aria-label={t("calendar.next.label")}
						onClick={() => goTo(addMonths(month, 1))}
					>
						{t("calendar.next")}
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
			<DueDialog
				task={dialogTask}
				names={names}
				onClose={() => setDialogTask(null)}
				returnFocusTo={dialogTrigger}
				onSave={move}
			/>
		</div>
	);
}
