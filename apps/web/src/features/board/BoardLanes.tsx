import type {
	StatusDTO,
	TaskCountsDTO,
	TaskSummaryDTO,
	ViewConfig,
} from "@ocicat/shared";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { searchKeys, useTaskSearch } from "../../api/search";
import { useT } from "../../i18n";
import { Avatar, Button, colorVars, Dialog } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { type TargetDialog, useTargetDialog } from "../common/useTargetDialog";
import type { TaskLookups } from "../tasks/TaskRow";
import { TypeIcon } from "../tasks/TypeIcon";
import type { Scope } from "../views/TaskScope";
import styles from "./Board.module.css";
import { CardList, LOOK_AHEAD } from "./BoardColumn";
import {
	BoardDnd,
	type DndLanes,
	useColumnDnd,
	useColumnDrag,
} from "./BoardDnd";
import { AddColumn, ColumnHeading } from "./ColumnHeading";
import {
	type Lane,
	type LaneField,
	laneKeyOf,
	laneName,
	laneRefusal,
	layoutLanes,
} from "./lanes";
import { moveControl } from "./MoveMenu";
import type { BoardMover, ColumnField } from "./moveCache";

/** The first lanes ask for their cards at once; the others when they come near the screen. */
const EAGER_LANES = 3;

/** A lane's key as a React key: null (the lane without a value) cannot be mistaken for an id. */
const idOf = (key: string | null) => JSON.stringify(key);

type ElementRef = RefObject<HTMLElement | null>;

/**
 * True once `ref` has come within `LOOK_AHEAD` of the box that scrolls (or at once when `eager`). It
 * starts looking only when `watching`: before that the board's layout is not the real one yet.
 */
function useNear(
	ref: ElementRef,
	root: ElementRef,
	eager: boolean,
	watching: boolean,
) {
	const [near, setNear] = useState(eager);
	useEffect(() => {
		const node = ref.current;
		if (near || !watching || !node) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) setNear(true);
			},
			{ root: root.current, rootMargin: LOOK_AHEAD },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [near, watching, ref, root]);
	return near;
}

/**
 * True once the board's first searches are answered, and from then on. Until the first lanes have
 * their cards every lane is short, so the ones after them would look near and load hundreds of
 * cards nobody sees (and every move would pay for them). Read after the cells have started asking.
 */
function useFirstCardsIn(scope: Scope): boolean {
	const qc = useQueryClient();
	const queryKey = searchKeys.scope(scope);
	const fetching = useIsFetching({ queryKey });
	const [done, setDone] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the key is rebuilt from `scope` at each draw; `fetching` is what changes
	useEffect(() => {
		if (!done && fetching === 0 && qc.isFetching({ queryKey }) === 0)
			setDone(true);
	}, [done, fetching, qc]);
	return done;
}

interface BoardView {
	scope: Scope;
	/** The columns: statuses, or on the workspace's board the categories (see `columnField`). */
	columns: readonly StatusDTO[];
	columnField: ColumnField;
	config: Pick<ViewConfig, "filter" | "sort">;
	field: LaneField;
	lookups: TaskLookups;
	mover: BoardMover;
	/** Which columns are open (a canceled one starts folded), and how to change that. */
	openColumns: ReadonlySet<string>;
	setColumnOpen(statusId: string, open: boolean): void;
	laneDialog: TargetDialog<TaskSummaryDTO>;
	root: RefObject<HTMLElement | null>;
	/** Whether the lanes past the first ones may look whether they are near (see `useFirstCardsIn`). */
	watching: boolean;
}

/** One column of one lane: the lane's tasks of that status, 50 at a time. */
function LaneCell({
	view,
	lane,
	status,
	near,
	droppable,
}: {
	view: BoardView;
	lane: Lane;
	status: StatusDTO;
	near: boolean;
	droppable: boolean;
}) {
	const t = useT();
	const { scope, config, field, lookups, mover, laneDialog } = view;
	const open = view.openColumns.has(status.id);
	const count = lane.perStatus.get(status.id) ?? 0;
	const pages = useTaskSearch(
		scope,
		config,
		[
			{ field, key: lane.key },
			{ field: view.columnField, key: status.id },
		],
		{ enabled: open && near && count > 0 },
	);
	const tasks = pages.data?.pages.flatMap((page) => page.items) ?? [];
	const { setColumnOpen } = view;
	// Stable, so holding a card over a folded cell keeps its timer to open the column.
	const setOpen = useCallback(
		(next: boolean) => setColumnOpen(status.id, next),
		[setColumnOpen, status.id],
	);
	const dnd = useColumnDnd({
		status,
		laneKey: lane.key,
		tasks,
		open,
		setOpen,
		droppable,
	});
	const label = t("board.lanes.cell", { status: status.name, lane: lane.name });
	// A card of another project is in the air: this cell takes nothing, and says why.
	const { closed } = dnd;
	return (
		// biome-ignore lint/a11y/useSemanticElements: a cell of cards, not a form; a fieldset would bring its own box
		<div
			ref={dnd.ref}
			{...dnd.props}
			role="group"
			aria-label={label}
			data-cell=""
			className={styles.cell}
			style={colorVars(status.color)}
			data-folded={!open || undefined}
		>
			{closed ? <p className={styles.closedNote}>{closed}</p> : null}
			{open ? (
				<CardList
					pages={pages}
					tasks={tasks}
					count={count}
					statusId={status.id}
					laneKey={lane.key}
					group={label}
					lookups={lookups}
					moveOf={(task) =>
						moveControl(
							mover,
							view.columns,
							config.sort,
							task,
							// A task never changes project here: no lane to choose.
							field === "project" ? undefined : laneDialog.openFor(task),
						)
					}
					root={view.root}
					emptyText={false}
				/>
			) : null}
		</div>
	);
}

/** A lane: its heading (a button that folds it) and, open, a cell per column. */
function LaneRow({
	view,
	lane,
	eager,
	droppable = true,
	level = 3,
}: {
	view: BoardView;
	lane: Lane;
	eager: boolean;
	/** False in "Otros": nothing may be dropped there. */
	droppable?: boolean;
	level?: 3 | 4;
}) {
	const id = useId();
	const ref = useRef<HTMLElement>(null);
	const near = useNear(ref, view.root, eager, view.watching);
	const [open, setOpen] = useState(true);
	const Heading = level === 3 ? "h3" : "h4";
	const mark =
		lane.key === null ? null : view.field === "project" ? (
			lane.project ? (
				<span
					className={styles.dot}
					style={colorVars(lane.project.color)}
					aria-hidden="true"
				/>
			) : null
		) : view.field === "owner" ? (
			<Avatar
				name={lane.name}
				src={lane.person?.avatarUrl ?? null}
				agent={lane.person?.kind === "agent"}
				color={lane.person?.avatarColor}
				size="sm"
				decorative
			/>
		) : (
			<TypeIcon type="epic" size={14} />
		);
	return (
		<section
			ref={ref}
			id={`lane-${id}`}
			data-lane=""
			className={styles.lane}
			aria-labelledby={`${id}-head`}
		>
			<Heading id={`${id}-head`} className={styles.laneHead}>
				<button
					type="button"
					className={styles.laneToggle}
					aria-expanded={open}
					aria-controls={`${id}-body`}
					onClick={() => setOpen((v) => !v)}
				>
					<ChevronDownIcon size={14} />
					{mark}
					<span className={styles.laneName}>{lane.name}</span>{" "}
					<span className={styles.count}>{lane.count}</span>
				</button>
			</Heading>
			{open ? (
				<div id={`${id}-body`} className={styles.laneCells}>
					{view.columns.map((status) => (
						<LaneCell
							key={status.id}
							view={view}
							lane={lane}
							status={status}
							near={near}
							droppable={droppable}
						/>
					))}
				</div>
			) : null}
		</section>
	);
}

/** The lanes past the first 50, together and folded: their cards can leave, none can come in. */
function OthersLane({
	view,
	lanes,
}: {
	view: BoardView;
	lanes: readonly Lane[];
}) {
	const t = useT();
	const id = useId();
	const [open, setOpen] = useState(false);
	const count = lanes.reduce((sum, lane) => sum + lane.count, 0);
	return (
		<section
			id={`lane-${id}`}
			data-lane=""
			className={styles.lane}
			aria-labelledby={`${id}-head`}
		>
			<h3 id={`${id}-head`} className={styles.laneHead}>
				<button
					type="button"
					className={styles.laneToggle}
					aria-expanded={open}
					aria-controls={`${id}-body`}
					onClick={() => setOpen((v) => !v)}
				>
					<ChevronDownIcon size={14} />
					<span className={styles.laneName}>{t("board.lanes.others")}</span>{" "}
					<span className={styles.count}>{count}</span>
				</button>
			</h3>
			{open ? (
				<div id={`${id}-body`}>
					<p className={styles.othersNote}>{t("board.lanes.othersNote")}</p>
					{lanes.map((lane) => (
						<LaneRow
							key={idOf(lane.key)}
							view={view}
							lane={lane}
							eager={false}
							droppable={false}
							level={4}
						/>
					))}
				</div>
			) : null}
		</section>
	);
}

/** "Mover a carril…": the other lanes on screen, one button each; choosing one changes only the lane. */
function LaneDialog({
	dialog,
	lanes,
	field,
	mover,
}: {
	dialog: TargetDialog<TaskSummaryDTO>;
	lanes: readonly Lane[];
	field: LaneField;
	mover: BoardMover;
}) {
	const t = useT();
	const reasonId = useId();
	const task = dialog.item;
	const current = task ? laneKeyOf(task, field) : undefined;
	const choices = lanes
		.filter((lane) => lane.key !== current)
		.map((lane) => ({
			lane,
			refusal: task ? laneRefusal(task, field, lane.key) : null,
		}));
	// The reasons the disabled lanes give, each written once under the list.
	const reasons = [
		...new Set(choices.flatMap((c) => (c.refusal ? [c.refusal] : []))),
	];
	return (
		<Dialog
			{...dialog.dialogProps}
			title={task ? t("board.lanes.dialogTitle", { ref: task.ref }) : ""}
		>
			{choices.length === 0 ? (
				<p>{t("board.lanes.dialogEmpty")}</p>
			) : (
				<ul className={styles.laneChoices}>
					{choices.map(({ lane, refusal }) => (
						<li key={idOf(lane.key)}>
							<Button
								variant="ghost"
								className={styles.laneChoice}
								disabled={refusal !== null}
								aria-describedby={
									refusal ? `${reasonId}-${refusal}` : undefined
								}
								onClick={() => {
									dialog.close();
									if (task)
										mover.move(task, mover.columnOf(task), null, {
											lane: lane.key,
											keepPlace: true,
										});
								}}
							>
								{lane.name}
							</Button>
						</li>
					))}
				</ul>
			)}
			{reasons.map((reason) => (
				<p
					key={reason}
					id={`${reasonId}-${reason}`}
					className={styles.othersNote}
				>
					{t(reason)}
				</p>
			))}
		</Dialog>
	);
}

/** A column's heading above the lanes: it folds the column, and moves it (see `ColumnHeading`). */
function HeadCell({
	status,
	open,
	setOpen,
	title,
}: {
	status: StatusDTO;
	open: boolean;
	setOpen(statusId: string, open: boolean): void;
	title: ReactNode;
}) {
	const drag = useColumnDrag(status.id);
	return (
		<div
			className={styles.headCell}
			style={colorVars(status.color)}
			data-folded={!open || undefined}
			data-column-dragging={drag.dragging || undefined}
			data-column-drop={drag.drop}
		>
			<ColumnHeading
				status={status}
				title={title}
				foldable={status.category === "canceled"}
				open={open}
				onToggle={() => setOpen(status.id, !open)}
				drag={drag}
			/>
		</div>
	);
}

/**
 * The board split into swimlanes (by person or by epic): the columns' headings on top, then a lane
 * per person or epic with a cell per column. Lanes come from the two-level counts, so a lane with
 * nothing that matches is never drawn; each can be folded. Past 50 lanes the rest go into "Otros".
 * A card moves between cells by dragging (mouse, finger, keyboard: ↑/↓ also cross lanes) or with
 * its "Mover" menu ("Mover a carril…").
 */
export function BoardLanes({
	scope,
	columns = scope.statuses,
	columnField = "status",
	config,
	field,
	laneCounts,
	columnHead,
	lookups,
	mover,
	boardRef,
}: {
	scope: Scope;
	/** The columns (a project's statuses when left out). */
	columns?: readonly StatusDTO[];
	/** What the columns are: statuses, or the categories of the workspace's board. */
	columnField?: ColumnField;
	config: Pick<ViewConfig, "filter" | "sort">;
	field: LaneField;
	/** The counts per lane, each split per status. */
	laneCounts: TaskCountsDTO;
	/** The heading of a column: its name, count and WIP. */
	columnHead(status: StatusDTO): ReactNode;
	lookups: TaskLookups;
	mover: BoardMover;
	boardRef: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const names = useMemo(
		() => ({
			people: scope.people,
			epics: scope.epics ?? [],
			projects: scope.projects,
		}),
		[scope.people, scope.epics, scope.projects],
	);
	const layout = useMemo(
		() => layoutLanes(field, laneCounts, names, t),
		[field, laneCounts, names, t],
	);
	// What was folded or opened by hand; any other column (one added later too) starts open, and a
	// canceled one folded.
	const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(
		() => new Map(),
	);
	const openColumns = useMemo(
		() =>
			new Set(
				columns
					.filter((s) => !(folded.get(s.id) ?? s.category === "canceled"))
					.map((s) => s.id),
			),
		[columns, folded],
	);
	const setColumnOpen = useCallback(
		(statusId: string, open: boolean) =>
			setFolded((current) => {
				if (current.get(statusId) === !open) return current;
				return new Map(current).set(statusId, !open);
			}),
		[],
	);
	const laneDialog = useTargetDialog<TaskSummaryDTO>();
	const watching = useFirstCardsIn(scope);
	const dndLanes = useMemo<DndLanes>(
		() => ({
			label: (key) => laneName(field, key, names, t),
			refusal: (task, key) => {
				const reason = laneRefusal(task, field, key);
				return reason ? t(reason) : null;
			},
			// Another project's lane is closed to a card, not just refused: no drop, no keyboard stop.
			...(field === "project"
				? {
						closed: (task: TaskSummaryDTO, key: string | null) =>
							key === task.projectId ? null : t("board.lanes.otherProject"),
					}
				: {}),
		}),
		[field, names, t],
	);
	const view: BoardView = {
		scope,
		columns,
		columnField,
		config,
		field,
		lookups,
		mover,
		openColumns,
		setColumnOpen,
		laneDialog,
		root: boardRef,
		watching,
	};
	const targets = [...layout.shown, ...(layout.empty ? [layout.empty] : [])];
	return (
		<>
			<BoardDnd
				mover={mover}
				statuses={columns}
				sort={config.sort}
				lookups={lookups}
				lanes={dndLanes}
			>
				<section
					ref={boardRef}
					className={styles.lanes}
					aria-label={t("board.label")}
					data-lanes=""
				>
					<div className={styles.lanesHead}>
						{columns.map((status) => (
							<HeadCell
								key={status.id}
								status={status}
								open={openColumns.has(status.id)}
								setOpen={setColumnOpen}
								title={columnHead(status)}
							/>
						))}
						<AddColumn />
					</div>
					{layout.shown.map((lane, i) => (
						<LaneRow
							key={idOf(lane.key)}
							view={view}
							lane={lane}
							eager={i < EAGER_LANES}
						/>
					))}
					{layout.others.length > 0 ? (
						<OthersLane view={view} lanes={layout.others} />
					) : null}
					{layout.empty ? (
						<LaneRow
							view={view}
							lane={layout.empty}
							eager={layout.shown.length < EAGER_LANES}
						/>
					) : null}
				</section>
			</BoardDnd>
			<LaneDialog
				dialog={laneDialog}
				lanes={targets}
				field={field}
				mover={mover}
			/>
		</>
	);
}
