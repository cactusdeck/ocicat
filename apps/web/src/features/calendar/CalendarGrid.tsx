import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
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
import {
	type DragEvent,
	memo,
	type ReactNode,
	type SyntheticEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Link } from "react-router";
import { type Locale, useT } from "../../i18n";
import { Button, Menu, type MenuSelectContext } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import { PriorityIcon } from "../../ui/PriorityIcon";
import { peekClick, usePeekOpener } from "../tasks/PeekProvider";
import taskStyles from "../tasks/Tasks.module.css";
import styles from "./Calendar.module.css";
import { DAY_CARDS } from "./calendarModel";

// The same press-and-move as the board: a click still opens the card, a short press on a phone scrolls.
const MOUSE_OPTIONS = { activationConstraint: { distance: 6 } };
const TOUCH_OPTIONS = { activationConstraint: { delay: 200, tolerance: 5 } };
const DROP_PREFIX = "day:";

/** The labels of the days, made once per language: a month draws 42 of them. */
export function useDayNames(locale: Locale) {
	return useMemo(() => {
		// setUTCFullYear keeps every year as written (Date.UTC would make 0050 into 1950).
		const utc = (day: string) => {
			const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
			const date = new Date(0);
			date.setUTCFullYear(y, m - 1, d);
			return date;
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
export type DayNames = ReturnType<typeof useDayNames>;

/** What an editable card's menu does; null where nothing can be moved (a guest, an archived project). */
export interface CardActions {
	openDue(task: TaskSummaryDTO): (context: MenuSelectContext) => void;
	openTask(task: TaskSummaryDTO): (context: MenuSelectContext) => void;
}

/**
 * Drag and drop for the month, with the mouse or a finger (after a short press). Each day is a place
 * to drop; with the keyboard the card's menu does the same ("Cambiar fecha límite…").
 */
export function CalendarDnd({
	names,
	onMove,
	children,
}: {
	names: DayNames;
	onMove(task: TaskSummaryDTO, to: string): void;
	children: ReactNode;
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
export const DayCell = memo(function DayCell({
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
export function DayList({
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
