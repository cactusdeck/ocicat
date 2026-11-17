import {
	addDays,
	daysBetween,
	type ExternalDependencyDTO,
	type TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import {
	type KeyboardEvent,
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Link as RouterLink } from "react-router";
import { useDensity } from "../../app/density";
import { type Locale, useT } from "../../i18n";
import { Button, Menu, type MenuSelectContext } from "../../ui";
import { MoreIcon } from "../../ui/icons";
import {
	columnGrid,
	lineBackground,
	longDay,
	monthLabel,
	placeDay,
	type RoadmapWindow,
	weekLabel,
} from "../roadmap/roadmapModel";
import { peekClick, usePeekOpener } from "../tasks/PeekProvider";
import { DependencyLayer, type Link } from "./DependencyLayer";
import { TRAY_TITLE_ID } from "./NoDatesTray";
import styles from "./Timeline.module.css";
import { TimelineBar } from "./TimelineBar";
import {
	ROW_PX,
	type Span,
	type TimelineRow,
	type TimelineZoom,
	visibleRows,
} from "./timelineModel";

const HELP_ID = "timeline-bar-help";

export interface GridProps {
	rows: readonly TimelineRow[];
	/** The dates each task shows (its own, or those being saved). */
	spanOf(task: TaskSummaryDTO): Span | null;
	links: readonly Link[];
	external: ReadonlyMap<string, readonly ExternalDependencyDTO[]>;
	win: RoadmapWindow;
	zoom: TimelineZoom;
	dayPx: number;
	today: string;
	locale: Locale;
	slug: string;
	canEdit: boolean;
	/** The task of the tray whose start day is being chosen with the keyboard. */
	placing: TaskSummaryDTO | null;
	onPlace(task: TaskSummaryDTO, day: string): void;
	onPlaceCancel(task: TaskSummaryDTO): void;
	rangeOf(span: Span): string;
	onSave(task: TaskSummaryDTO, span: Span): void;
	onLink(fromId: string, toId: string): void;
	addDependency(task: TaskSummaryDTO): (context: MenuSelectContext) => void;
	noEpic: string;
}

/**
 * The lanes of the timeline: a header with the scale, then one row per epic and per dated task.
 * The box scrolls both ways by itself (the page never scrolls sideways) and only the rows near its
 * view are drawn: every row is `ROW_PX` of the density tall, so the others are just room.
 */
export function TimelineGrid(props: GridProps) {
	const {
		rows,
		spanOf,
		links,
		external,
		win,
		zoom,
		dayPx,
		today,
		locale,
		canEdit,
		placing,
	} = props;
	const t = useT();
	const peek = usePeekOpener();
	const box = useRef<HTMLDivElement>(null);
	// From the density's state, not measured from the stylesheet: the row window must be exact.
	const rowPx = ROW_PX[useDensity().density];
	const [range, setRange] = useState(() =>
		visibleRows(0, 0, rows.length, rowPx),
	);
	const [linking, setLinking] = useState(false);

	const measure = useCallback(() => {
		const el = box.current;
		if (!el) return;
		const next = visibleRows(el.scrollTop, el.clientHeight, rows.length, rowPx);
		setRange((prev) =>
			prev.start === next.start && prev.end === next.end ? prev : next,
		);
	}, [rows.length, rowPx]);
	useLayoutEffect(() => {
		measure();
		const el = box.current;
		if (!el) return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [measure]);

	// A task placed from the tray gets the focus on its bar. Its row may be far from the rows drawn
	// (a long project): the box scrolls there first, and the bar is focused once it is drawn.
	const [reveal, setReveal] = useState<string | null>(null);
	const { onPlace } = props;
	const place = useCallback(
		(task: TaskSummaryDTO, day: string) => {
			setReveal(task.id);
			onPlace(task, day);
		},
		[onPlace],
	);
	useLayoutEffect(() => {
		if (reveal === null) return;
		const el = box.current;
		const index = rows.findIndex((row) => row.task?.id === reveal);
		if (el && index >= 0 && (index < range.start || index >= range.end)) {
			el.scrollTop = Math.max(0, (index + 0.5) * rowPx - el.clientHeight / 2);
			measure();
			return;
		}
		setReveal(null);
		// Its new dates are drawn in the same pass as the tray lets it go; a filter that hides it
		// leaves no row, and the focus goes to the tray it came from (or the lanes, if it was the last).
		const bar =
			index >= 0
				? el?.querySelector<HTMLElement>(`[data-bar="${reveal}"]`)
				: null;
		(bar ?? document.getElementById(TRAY_TITLE_ID) ?? el)?.focus();
	}, [reveal, rows, range, rowPx, measure]);

	const lanesWidth = win.days * dayPx;
	const columns = columnGrid(win);
	const now = placeDay(win, today);
	const open = useCallback(
		(ref: string, from: HTMLElement) => peek?.(ref, from),
		[peek],
	);
	const { slug, rangeOf, onSave, onLink, addDependency, noEpic } = props;
	const ctx = useMemo<RowContext>(
		() => ({
			slug,
			canEdit,
			win,
			dayPx,
			rangeOf,
			onSave,
			onLink,
			addDependency,
			noEpic,
			rowPx,
			onOpen: open,
			onLinking: setLinking,
		}),
		[
			slug,
			canEdit,
			win,
			dayPx,
			rangeOf,
			onSave,
			onLink,
			addDependency,
			noEpic,
			rowPx,
			open,
		],
	);
	const scaleName =
		zoom === "week"
			? "timeline.scale.week"
			: zoom === "month"
				? "roadmap.scale.month"
				: "roadmap.scale.quarter";

	return (
		// biome-ignore lint/a11y/useSemanticElements: a div that scrolls; a <section> would still need the tabindex below
		<div
			ref={box}
			role="region"
			aria-label={t("timeline.title")}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box must be focusable for keyboard users
			tabIndex={0}
			className={styles.scroller}
			onScroll={measure}
		>
			<div
				className={styles.canvas}
				data-zoom={zoom}
				data-today={now.edge === null ? "in" : "out"}
				data-linking={linking ? "true" : undefined}
				style={
					{
						"--lanes-w": `${lanesWidth}px`,
						"--tracks": columns.tracks,
						"--lines": lineBackground(columns.lines),
						"--today": `${now.left}%`,
						"--row-px": `${rowPx}px`,
					} as React.CSSProperties
				}
			>
				<p id={HELP_ID} className={styles.srOnly}>
					{t(canEdit ? "timeline.bar.help" : "timeline.bar.readOnly")}
				</p>
				<div className={styles.head}>
					<span className={styles.corner} />
					<div className={styles.scaleBox} data-lanes="">
						<ol className={styles.scale} aria-label={t(scaleName)}>
							{win.columns.map((c) => (
								<li key={c.start} className={styles.scaleCell}>
									{zoom === "week"
										? weekLabel(c.start, locale)
										: zoom === "month"
											? monthLabel(c.start, locale)
											: t("roadmap.quarter", {
													quarter: c.quarter,
													year: c.year,
												})}
								</li>
							))}
						</ol>
						{placing ? (
							<DayCursor
								key={placing.id}
								task={placing}
								win={win}
								dayPx={dayPx}
								today={today}
								locale={locale}
								onPlace={place}
								onCancel={props.onPlaceCancel}
							/>
						) : null}
					</div>
				</div>
				<div
					className={styles.body}
					style={{ height: `${rows.length * rowPx}px` }}
				>
					<DependencyLayer
						links={links}
						win={win}
						dayPx={dayPx}
						rows={rows.length}
						rowPx={rowPx}
						range={range}
					/>
					{rows.slice(range.start, range.end).map((row, i) => (
						<Row
							key={row.key}
							row={row}
							index={range.start + i}
							span={row.task ? spanOf(row.task) : null}
							external={row.task ? external.get(row.task.id) : undefined}
							ctx={ctx}
						/>
					))}
				</div>
			</div>
		</div>
	);
}

/** What every row shares; one object for the life of the grid's settings, so rows redraw only when theirs change. */
interface RowContext
	extends Pick<
		GridProps,
		| "slug"
		| "canEdit"
		| "win"
		| "dayPx"
		| "rangeOf"
		| "onSave"
		| "onLink"
		| "addDependency"
		| "noEpic"
	> {
	/** How tall each row is (the density's). */
	rowPx: number;
	onOpen(ref: string, from: HTMLElement): void;
	onLinking(on: boolean): void;
}

/** One row: the name (with its menu) on the left, the bar on the lane. */
const Row = memo(function Row({
	row,
	index,
	span,
	external,
	ctx: grid,
}: {
	row: TimelineRow;
	index: number;
	span: Span | null;
	external: readonly ExternalDependencyDTO[] | undefined;
	ctx: RowContext;
}) {
	const t = useT();
	const peek = usePeekOpener();
	const task = row.task;
	const group = row.kind === "group";
	const ref = task?.ref ?? (group ? row.epic?.ref : undefined);
	const title = task?.title ?? (group ? row.epic?.title : undefined);
	return (
		<div
			className={styles.row}
			data-row={row.key}
			data-kind={row.kind}
			style={{ top: `${index * grid.rowPx}px` }}
		>
			<div className={styles.label}>
				{ref ? (
					<RouterLink
						to={`/w/${grid.slug}/t/${ref}`}
						className={styles.name}
						onClick={(event) => peekClick(event, peek, ref)}
					>
						<span className={styles.ref}>{ref}</span>
						{group ? <strong>{title}</strong> : title}
					</RouterLink>
				) : (
					<strong className={styles.name}>{grid.noEpic}</strong>
				)}
				{task && external ? (
					<ExternalMarks task={task} marks={external} />
				) : null}
				{task && grid.canEdit ? (
					<Menu
						align="end"
						trigger={
							<Button
								size="sm"
								variant="ghost"
								className={styles.more}
								aria-label={t("timeline.actions", { ref: task.ref })}
							>
								<MoreIcon size={14} />
							</Button>
						}
						items={[
							{
								id: "open",
								label: t("timeline.open"),
								onSelect: ({ triggerRef }) => {
									if (triggerRef.current)
										grid.onOpen(task.ref, triggerRef.current);
								},
							},
							{
								id: "dependency",
								label: t("timeline.addDependency"),
								onSelect: grid.addDependency(task),
							},
						]}
					/>
				) : null}
			</div>
			<div className={styles.lane} data-lanes="">
				{task && span ? (
					<TimelineBar
						task={task}
						span={span}
						win={grid.win}
						dayPx={grid.dayPx}
						canEdit={grid.canEdit}
						epic={group}
						helpId={HELP_ID}
						rangeOf={grid.rangeOf}
						onSave={grid.onSave}
						onOpen={grid.onOpen}
						onLink={grid.onLink}
						onLinking={grid.onLinking}
					/>
				) : null}
			</div>
		</div>
	);
});

/** "Blocks / blocked by N tasks of other projects": an icon with that name, never an arrow. */
function ExternalMarks({
	task,
	marks,
}: {
	task: TaskSummaryDTO;
	marks: readonly ExternalDependencyDTO[];
}) {
	const t = useT();
	return (
		<>
			{marks.map((m) => {
				const one = m.count === 1;
				const key =
					m.direction === "blocks"
						? one
							? "timeline.external.blocksOne"
							: "timeline.external.blocks"
						: one
							? "timeline.external.blockedByOne"
							: "timeline.external.blockedBy";
				const name = t(key, { ref: task.ref, count: m.count });
				return (
					<span
						key={m.direction}
						role="img"
						aria-label={name}
						title={name}
						className={styles.external}
						data-direction={m.direction}
					>
						{m.direction === "blocks" ? "↗" : "↙"}
					</span>
				);
			})}
		</>
	);
}

/**
 * The day a task from the tray starts, chosen with the keyboard: arrows move it a day, Enter
 * keeps it, Escape gives up. It is a slider over the days of the window.
 */
function DayCursor({
	task,
	win,
	dayPx,
	today,
	locale,
	onPlace,
	onCancel,
}: {
	task: TaskSummaryDTO;
	win: RoadmapWindow;
	dayPx: number;
	today: string;
	locale: Locale;
	onPlace(task: TaskSummaryDTO, day: string): void;
	onCancel(task: TaskSummaryDTO): void;
}) {
	const t = useT();
	const cursor = useRef<HTMLSpanElement>(null);
	const done = useRef(false);
	const first = daysBetween(win.start, today);
	const [at, setAt] = useState(first >= 0 && first < win.days ? first : 0);
	const day = addDays(win.start, at);
	const thisYear = Number(today.slice(0, 4));
	useEffect(() => {
		cursor.current?.focus();
	}, []);
	useEffect(() => {
		cursor.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
	});

	function onKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			const step = event.key === "ArrowRight" ? 1 : -1;
			setAt((n) => Math.min(win.days - 1, Math.max(0, n + step)));
		} else if (event.key === "Enter") {
			event.preventDefault();
			done.current = true;
			onPlace(task, day);
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			done.current = true;
			onCancel(task);
		}
	}

	return (
		<span
			ref={cursor}
			role="slider"
			tabIndex={0}
			className={styles.cursor}
			style={{ left: `${at * dayPx}px`, width: `${Math.max(dayPx, 8)}px` }}
			aria-label={t("timeline.pickDay", { ref: task.ref })}
			aria-valuemin={0}
			aria-valuemax={win.days - 1}
			aria-valuenow={at}
			aria-valuetext={longDay(day, locale, thisYear)}
			onKeyDown={onKeyDown}
			onBlur={(event) => {
				// Leaving it for anything but the page itself gives up, as Escape does.
				if (!done.current && event.relatedTarget) {
					done.current = true;
					onCancel(task);
				}
			}}
		/>
	);
}
