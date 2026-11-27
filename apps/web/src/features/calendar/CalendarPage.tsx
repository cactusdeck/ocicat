import type {
	ProjectDetailDTO,
	TaskSummaryDTO,
	WeekStart,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import {
	type Announcements,
	DndContext,
	type DragEndEvent,
	DragOverlay,
	type DragStartEvent,
	MouseSensor,
	pointerWithin,
	TouchSensor,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { useQueryClient } from "@tanstack/react-query";
import {
	type DragEvent,
	type FormEvent,
	memo,
	type SyntheticEvent,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Link, useSearchParams } from "react-router";
import { useWorkspaceTheme } from "../../api/queries";
import {
	invalidateTaskSearch,
	useAllTasks,
	useSearchTotal,
	useTaskCounts,
} from "../../api/search";
import { usePatchTask } from "../../api/tasks";
import { useToday } from "../../api/today";
import { type Locale, useLocale, useT } from "../../i18n";
import {
	Button,
	Dialog,
	Field,
	Input,
	Menu,
	type MenuSelectContext,
	useToast,
} from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { PriorityIcon } from "../../ui/PriorityIcon";
import { announce } from "../common/announce";
import { FormError } from "../common/FormError";
import { Notice } from "../common/Notice";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useCurrentProject } from "../projects/ProjectContext";
import { ButtonGroup } from "../roadmap/ScrollBox";
import { useShell } from "../shell/ShellContext";
import { PeekProvider, peekClick, usePeekOpener } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import { PROJECT_DEFAULTS } from "../views/defaults";
import { FilterBar } from "../views/FilterBar";
import { useProjectScope } from "../views/TaskScope";
import { useViewState, writeView } from "../views/viewState";
import styles from "./Calendar.module.css";
import {
	addMonths,
	byDay,
	DAY_CARDS,
	monthGrid,
	monthOf,
	moveDue,
	noDueFilter,
	parseMonth,
} from "./calendarModel";

/** Read by `scripts/check-bundle.mjs`: this string must be in the page's chunk and never in the initial JavaScript. */
const CHUNK_MARKER = "pulso-calendar-page";

/** The most tasks the calendar draws at once, as the timeline; past it the person is told to filter. */
const MAX_TASKS = 2000;
/** The address and filters are the list's, as on the timeline. */
const DEFAULTS = PROJECT_DEFAULTS.list;
/** Under this width each day only says how many tasks it has; the chosen day's list shows below. */
const NARROW = "(max-width: 639px)";
// The same press-and-move as the board: a click still opens the card, a short press on a phone scrolls.
const MOUSE_OPTIONS = { activationConstraint: { distance: 6 } };
const TOUCH_OPTIONS = { activationConstraint: { delay: 200, tolerance: 5 } };
const DROP_PREFIX = "day:";

type DueChange = ReturnType<typeof moveDue>;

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

/** The labels of the days, made once per language: a month draws 42 of them. */
function useDayNames(locale: Locale) {
	return useMemo(() => {
		const utc = (day: string) => {
			const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
			return new Date(Date.UTC(y, m - 1, d));
		};
		const format = (options: Intl.DateTimeFormatOptions) => {
			const f = new Intl.DateTimeFormat(locale, {
				...options,
				timeZone: "UTC",
			});
			return (day: string) => f.format(utc(day));
		};
		return {
			/** "10 de marzo" */
			day: format({ day: "numeric", month: "long" }),
			/** "martes, 10 de marzo" */
			weekdayDay: format({ weekday: "long", day: "numeric", month: "long" }),
			/** "1 mar" (the first of a month in the grid) */
			short: format({ day: "numeric", month: "short" }),
			/** "marzo de 2026" */
			month: format({ month: "long", year: "numeric" }),
			weekday: format({ weekday: "short" }),
			weekdayLong: format({ weekday: "long" }),
		};
	}, [locale]);
}
type DayNames = ReturnType<typeof useDayNames>;

/**
 * Saving a due date. The new day shows at once and stays, whatever a refresh brings in meanwhile,
 * until the server has it and the tasks were read again; a refusal puts the card back and says why.
 */
function useDueMoves(projectId: string) {
	const t = useT();
	const qc = useQueryClient();
	const toast = useToast();
	const { mutateAsync: patch } = usePatchTask();
	const [pending, setPending] = useState<ReadonlyMap<string, DueChange>>(
		() => new Map(),
	);
	const save = useCallback(
		async (task: TaskSummaryDTO, change: DueChange) => {
			setPending((prev) => new Map(prev).set(task.id, change));
			try {
				await patch({ id: task.id, ...change });
			} catch (error) {
				toast.show({
					title: error instanceof Error ? error.message : t("errors.generic"),
					tone: "error",
				});
			}
			// Read again (cancelling a read that started before the write) before the day is let go.
			await invalidateTaskSearch(qc, projectId);
			setPending((prev) => {
				// A newer move of the same card keeps its own day.
				if (prev.get(task.id) !== change) return prev;
				const next = new Map(prev);
				next.delete(task.id);
				return next;
			});
		},
		[patch, qc, projectId, t, toast],
	);
	return { pending, save };
}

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
	const { isGuest } = useShell();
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
	const moves = useDueMoves(project.id);
	const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
	const headingId = useId();
	const [chosen, setChosen] = useState<string | null>(null);
	const [dialogTask, setDialogTask] = useState<TaskSummaryDTO | null>(null);
	const dialogTrigger = useRef<HTMLElement | null>(null);
	/** The "+N más" that opened the day's list: closing it gives the focus back there. */
	const listOpener = useRef<HTMLElement | null>(null);
	const monthName = names.month(`${month}-01`);
	useDocumentTitle(`${t("calendar.title")} · ${project.name}`, workspace.name);

	const canEdit = !isGuest && project.archivedAt === null;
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
		setChosen(null);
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
	const openList = useCallback((day: string, from: HTMLElement) => {
		listOpener.current = from;
		setChosen(day);
		setFocusList(true);
	}, []);
	const closeList = () => {
		setChosen(null);
		setFocusList(false);
		const back = listOpener.current;
		if (back?.isConnected) back.focus();
	};
	const choose = useCallback((day: string) => {
		setChosen(day);
		setFocusList(false);
	}, []);

	// On a narrow screen a day is always chosen: today when it is in the month, else the 1st.
	const listDay =
		chosen ??
		(narrow ? (monthOf(today) === month ? today : `${month}-01`) : null);

	const weeks = useMemo(
		() =>
			Array.from({ length: 6 }, (_, w) => grid.days.slice(w * 7, w * 7 + 7)),
		[grid],
	);
	const loading = !all.data;

	let body: React.ReactNode;
	if (all.isError) {
		body = (
			<ErrorState
				message={t("calendar.loadError")}
				onRetry={() => void all.refetch()}
			/>
		);
	} else {
		body = (
			<CalendarDnd names={names} onMove={move}>
				{all.data?.truncated ? (
					<div className={taskStyles.notice}>
						<Notice>{t("calendar.truncated", { count: MAX_TASKS })}</Notice>
					</div>
				) : null}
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
			</CalendarDnd>
		);
	}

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
			{noDueHref && noDueCount > 0 ? (
				<p className={styles.meta}>
					<Link to={noDueHref} className={styles.noDue}>
						{noDueCount === 1
							? t("calendar.noDueOne")
							: t("calendar.noDue", { count: noDueCount })}
					</Link>
				</p>
			) : null}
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

/** What an editable card's menu does; null where nothing can be moved (a guest, an archived project). */
interface CardActions {
	openDue(task: TaskSummaryDTO): (context: MenuSelectContext) => void;
	openTask(task: TaskSummaryDTO): (context: MenuSelectContext) => void;
}

/**
 * Drag and drop for the month, with the mouse or a finger (after a short press). Each day is a place
 * to drop; with the keyboard the card's menu does the same ("Cambiar fecha límite…").
 */
function CalendarDnd({
	names,
	onMove,
	children,
}: {
	names: DayNames;
	onMove(task: TaskSummaryDTO, to: string): void;
	children: React.ReactNode;
}) {
	const t = useT();
	const sensors = useSensors(
		useSensor(MouseSensor, MOUSE_OPTIONS),
		useSensor(TouchSensor, TOUCH_OPTIONS),
	);
	const [active, setActive] = useState<TaskSummaryDTO | null>(null);
	const announcements = useMemo<Announcements>(
		() => ({
			onDragStart: ({ active: a }) =>
				t("calendar.dnd.pickedUp", { ref: taskOf(a.data.current)?.ref ?? "" }),
			onDragOver: ({ active: a, over }) => {
				const day = dayOf(over?.id);
				return day
					? t("calendar.dnd.over", {
							ref: taskOf(a.data.current)?.ref ?? "",
							day: names.day(day),
						})
					: undefined;
			},
			// A finished move says its own result (`announce` in the page).
			onDragEnd: ({ active: a, over }) => {
				const task = taskOf(a.data.current);
				const day = dayOf(over?.id);
				return day && task && day !== task.dueDate
					? undefined
					: t("calendar.dnd.cancelled", { ref: task?.ref ?? "" });
			},
			onDragCancel: ({ active: a }) =>
				t("calendar.dnd.cancelled", { ref: taskOf(a.data.current)?.ref ?? "" }),
		}),
		[t, names],
	);
	const onDragStart = (event: DragStartEvent) =>
		setActive(taskOf(event.active.data.current) ?? null);
	const onDragEnd = ({ active: a, over }: DragEndEvent) => {
		setActive(null);
		const task = taskOf(a.data.current);
		const day = dayOf(over?.id);
		if (task && day) onMove(task, day);
	};
	return (
		<DndContext
			sensors={sensors}
			collisionDetection={pointerWithin}
			onDragStart={onDragStart}
			onDragEnd={onDragEnd}
			onDragCancel={() => setActive(null)}
			accessibility={{
				announcements,
				screenReaderInstructions: { draggable: t("calendar.dnd.instructions") },
			}}
		>
			{children}
			<DragOverlay dropAnimation={null}>
				{active ? (
					// A picture of the card, not a second task: hidden from readers, nothing focusable.
					<ul className={styles.overlay} aria-hidden="true" inert>
						<li className={styles.card}>
							<span className={styles.title}>{active.title}</span>
						</li>
					</ul>
				) : null}
			</DragOverlay>
		</DndContext>
	);
}

/** The task a dragged card carries. */
const taskOf = (data: unknown) =>
	(data as { task?: TaskSummaryDTO } | undefined)?.task;
/** The day a drop place stands for, or null for anything else. */
const dayOf = (id: unknown) => {
	const text = String(id ?? "");
	return text.startsWith(DROP_PREFIX) ? text.slice(DROP_PREFIX.length) : null;
};

interface DayCellProps {
	day: string;
	outside: boolean;
	today: boolean;
	tasks: readonly TaskSummaryDTO[] | undefined;
	narrow: boolean;
	chosen: boolean;
	names: DayNames;
	slug: string;
	actions: CardActions | null;
	onMore(day: string, from: HTMLElement): void;
	onChoose(day: string): void;
}

/** One day of the grid: a place to drop, its first cards and "+N más" (or, narrow, its count). */
const DayCell = memo(function DayCell({
	day,
	outside,
	today,
	tasks = NONE,
	narrow,
	chosen,
	names,
	slug,
	actions,
	onMore,
	onChoose,
}: DayCellProps) {
	const t = useT();
	const { setNodeRef, isOver } = useDroppable({
		id: `${DROP_PREFIX}${day}`,
		disabled: actions === null,
	});
	const label = names.day(day);
	const number = day.endsWith("-01")
		? names.short(day)
		: String(Number(day.slice(8)));
	const more = tasks.length - DAY_CARDS;
	return (
		<td
			ref={setNodeRef}
			data-day={day}
			data-outside={outside || undefined}
			data-over={isOver || undefined}
			aria-current={today ? "date" : undefined}
			className={styles.day}
		>
			{narrow ? (
				<button
					type="button"
					className={styles.dayButton}
					aria-pressed={chosen}
					aria-label={
						tasks.length === 0
							? t("calendar.day.countNone", { day: label })
							: tasks.length === 1
								? t("calendar.day.countOne", { day: label })
								: t("calendar.day.count", { day: label, count: tasks.length })
					}
					onClick={() => onChoose(day)}
				>
					<span className={styles.number}>{number}</span>
					{tasks.length > 0 ? (
						<span className={styles.count}>{tasks.length}</span>
					) : null}
				</button>
			) : (
				<>
					<span className={styles.number} aria-hidden="true">
						{number}
					</span>
					<span className={taskStyles.srOnly}>{label}</span>
					{tasks.length > 0 ? (
						<ul className={styles.cards}>
							{tasks.slice(0, DAY_CARDS).map((task) => (
								<CalendarCard
									key={task.id}
									task={task}
									where="cell"
									slug={slug}
									actions={actions}
								/>
							))}
						</ul>
					) : null}
					{more > 0 ? (
						<button
							type="button"
							className={styles.more}
							data-more={day}
							aria-label={t("calendar.more.label", { count: more, day: label })}
							onClick={(event) => onMore(day, event.currentTarget)}
						>
							{t("calendar.more", { count: more })}
						</button>
					) : null}
				</>
			)}
		</td>
	);
}, sameDayCell);
const NONE: readonly TaskSummaryDTO[] = [];

/**
 * A move builds the lists of every day again: a cell is drawn again only when its own list holds
 * other tasks (or other copies of them), so moving one card draws two days, not 42.
 */
function sameDayCell(a: DayCellProps, b: DayCellProps): boolean {
	const keys = Object.keys(a) as (keyof DayCellProps)[];
	return keys.every((key) =>
		key === "tasks" ? sameList(a.tasks, b.tasks) : Object.is(a[key], b[key]),
	);
}
const sameList = (
	a: readonly TaskSummaryDTO[] | undefined,
	b: readonly TaskSummaryDTO[] | undefined,
) =>
	a === b ||
	(a !== undefined &&
		b !== undefined &&
		a.length === b.length &&
		a.every((task, i) => task === b[i]));

/** The whole list of one day, below the grid: what "+N más" opens, and on a phone the chosen day. */
function DayList({
	day,
	tasks,
	names,
	slug,
	actions,
	focus,
	onClose,
}: {
	day: string;
	tasks: readonly TaskSummaryDTO[];
	names: DayNames;
	slug: string;
	actions: CardActions | null;
	/** Opened from "+N más": the heading takes the focus. */
	focus: boolean;
	/** Null on a narrow screen, where a day is always chosen. */
	onClose: (() => void) | null;
}) {
	const t = useT();
	const id = `calendar-list-${day}`;
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		if (focus) heading.current?.focus();
	}, [focus]);
	return (
		<section className={styles.dayList} aria-labelledby={id}>
			<div className={styles.dayListHead}>
				<h3 id={id} ref={heading} className={styles.dayListTitle} tabIndex={-1}>
					{names.weekdayDay(day)}
				</h3>
				{onClose ? (
					<Button size="sm" variant="ghost" onClick={onClose}>
						{t("calendar.dayList.close")}
					</Button>
				) : null}
			</div>
			{tasks.length === 0 ? (
				<p className={styles.meta}>{t("calendar.dayList.empty")}</p>
			) : (
				<ul className={styles.cards}>
					{tasks.map((task) => (
						<CalendarCard
							key={task.id}
							task={task}
							where="list"
							slug={slug}
							actions={actions}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

interface CardProps {
	task: TaskSummaryDTO;
	/** A task can be in its day and in the day's list at once: each copy is its own draggable. */
	where: "cell" | "list";
	slug: string;
	actions: CardActions | null;
}

/** A task on its due date: the link opens it in the side panel; the menu moves it. */
const CalendarCard = memo(function CalendarCard(props: CardProps) {
	return props.actions ? (
		<DraggableCard {...props} actions={props.actions} />
	) : (
		<Card {...props} />
	);
});

function DraggableCard(props: CardProps & { actions: CardActions }) {
	const t = useT();
	const { task, where } = props;
	const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
		id: `${where}:${task.id}`,
		data: { task },
		attributes: { roleDescription: t("calendar.dnd.role") },
	});
	// Only lifted with the mouse or a finger: the keyboard uses the menu, so the card is not a button.
	const aria = {
		"aria-roledescription": attributes["aria-roledescription"],
		"aria-describedby": attributes["aria-describedby"],
	};
	// The menu is drawn in a portal, but React events still reach the card through it: only what
	// happens inside the card itself may lift it.
	const own = useMemo(
		() =>
			Object.fromEntries(
				Object.entries(listeners ?? {}).map(([name, handler]) => [
					name,
					(event: SyntheticEvent<HTMLElement>) => {
						if (event.currentTarget.contains(event.target as Node))
							(handler as (e: SyntheticEvent) => void)(event);
					},
				]),
			),
		[listeners],
	);
	return (
		<Card
			{...props}
			cardRef={setNodeRef}
			extra={{
				...aria,
				...own,
				"data-dragging": isDragging || undefined,
				onDragStart: noLinkDrag,
			}}
		/>
	);
}

function Card({
	task,
	slug,
	actions,
	cardRef,
	extra,
}: CardProps & {
	cardRef?: (el: HTMLElement | null) => void;
	extra?: Record<string, unknown>;
}) {
	const t = useT();
	const peek = usePeekOpener();
	return (
		<li ref={cardRef} data-card={task.id} className={styles.card} {...extra}>
			<span
				role="img"
				className={styles.priority}
				aria-label={t("tasks.row.priority", {
					name: t(`priority.${task.priority}`),
				})}
			>
				<PriorityIcon priority={task.priority} size={12} />
			</span>
			<span className={styles.ref}>{task.ref}</span>
			<Link
				to={`/w/${slug}/t/${task.ref}`}
				className={styles.title}
				onClick={(event) => peekClick(event, peek, task.ref)}
			>
				{task.title}
			</Link>
			{actions ? (
				<Menu
					align="end"
					trigger={
						<Button
							variant="ghost"
							size="sm"
							className={styles.menu}
							data-card-menu=""
							aria-label={t("calendar.actions", { ref: task.ref })}
						>
							<MoreIcon />
						</Button>
					}
					items={[
						{
							id: "open",
							label: t("calendar.open"),
							onSelect: actions.openTask(task),
						},
						{
							id: "due",
							label: t("calendar.changeDue"),
							onSelect: actions.openDue(task),
						},
					]}
				/>
			) : null}
		</li>
	);
}

/** The title link would start the browser's own link drag, which takes the pointer away. */
function noLinkDrag(event: DragEvent<HTMLElement>) {
	event.preventDefault();
}

/**
 * "Cambiar fecha límite…": the keyboard's way to move a card. Saving closes at once (the card moves
 * as it does when dragged) and the focus follows the card to its new day.
 */
function DueDialog({
	task,
	names,
	onClose,
	returnFocusTo,
	onSave,
}: {
	task: TaskSummaryDTO | null;
	names: DayNames;
	onClose(): void;
	returnFocusTo: React.RefObject<HTMLElement | null>;
	onSave(task: TaskSummaryDTO, to: string): void;
}) {
	const t = useT();
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [shown, setShown] = useState<TaskSummaryDTO | null>(null);
	const moved = useRef<TaskSummaryDTO | null>(null);
	const open = task !== null;
	// Every opening starts from the task's own date (the title stays while the dialog closes).
	const [wasOpen, setWasOpen] = useState(false);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (task) {
			setShown(task);
			setValue(task.dueDate ?? "");
			setError(null);
		}
	}
	const valid = /^\d{4}-\d{2}-\d{2}$/.test(value);
	const startMoves = task && valid ? moveDue(task, value).startDate : undefined;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!task) return;
		if (!valid) {
			setError(t("calendar.changeDue.required"));
			return;
		}
		moved.current = task;
		onSave(task, value);
		onClose();
	};
	const formId = useId();

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			returnFocusTo={returnFocusTo}
			title={shown ? t("calendar.changeDue.title", { ref: shown.ref }) : ""}
			afterClose={() => {
				const task = moved.current;
				moved.current = null;
				if (task) focusCard(task.id, value);
			}}
			footer={
				<>
					<Button variant="secondary" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" form={formId}>
						{t("common.save")}
					</Button>
				</>
			}
		>
			<form id={formId} onSubmit={submit} noValidate>
				<FormError message={error} />
				<Field label={t("calendar.changeDue.field")}>
					<Input
						type="date"
						value={value}
						required
						onChange={(e) => setValue(e.target.value)}
					/>
				</Field>
				{startMoves ? (
					<p className={styles.meta}>
						{t("calendar.changeDue.startMoves", {
							start: names.day(startMoves),
						})}
					</p>
				) : null}
			</form>
		</Dialog>
	);
}

/**
 * After a move from the keyboard the focus follows the card: its menu in the new day, else that
 * day's "+N más", else the month's heading (the day is in another month).
 */
function focusCard(taskId: string, day: string) {
	const target =
		document.querySelector<HTMLElement>(
			`td[data-day] [data-card="${taskId}"] [data-card-menu]`,
		) ??
		document.querySelector<HTMLElement>(`[data-more="${day}"]`) ??
		document.querySelector<HTMLElement>("[data-calendar-month]");
	target?.focus();
}
