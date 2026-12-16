import {
	type Active,
	type Announcements,
	type CollisionDetection,
	DndContext,
	type DragEndEvent,
	type DragMoveEvent,
	type DragOverEvent,
	DragOverlay,
	type DragStartEvent,
	type DroppableContainer,
	KeyboardSensor,
	MouseSensor,
	type Over,
	TouchSensor,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	SortableContext,
	type SortingStrategy,
	useSortable,
} from "@dnd-kit/sortable";
import { getEventCoordinates } from "@dnd-kit/utilities";
import type { StatusDTO, TaskSort, TaskSummaryDTO } from "@ocicat/shared";
import {
	createContext,
	type DragEvent,
	memo,
	type ReactNode,
	type SyntheticEvent,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import { colorVars } from "../../ui";
import type { TaskLookups } from "../tasks/TaskRow";
import styles from "./Board.module.css";
import { boardKeyboardCoordinates } from "./boardKeyboard";
import { type ColumnTools, useColumnTools } from "./columnTools";
import {
	columnDropId,
	type DropColumn,
	type DropPosition,
	type DropTarget,
	dropTarget,
	isSamePlace,
	sameCell,
} from "./dropTarget";
import { type MoveControl, sameMoveControl } from "./MoveMenu";
import { type BoardMover, isManualOrder } from "./moveCache";
import { sameTask, TaskCard } from "./TaskCard";

export { type DropTarget, dropTarget } from "./dropTarget";

/** A mouse must move this far before it is a drag; less is a click on the card. */
export const MOUSE_DISTANCE = 6;
/** A finger must rest this long before it is a drag; moving earlier is the page scrolling. */
export const TOUCH_DELAY = 200;
const TOUCH_TOLERANCE = 5;
/** Held this long over a folded column, it opens. */
export const UNFOLD_DELAY = 600;

/**
 * What a column (or a cell of a lane) tells the board about itself, for the announcements and for
 * finding a card.
 */
interface ColumnInfo {
	status: Pick<StatusDTO, "id" | "name">;
	/** The lane of a cell; left out on a board without lanes. */
	laneKey?: string | null;
	tasks: readonly TaskSummaryDTO[];
}

/** One key per column, or per cell of a lane. */
const cellKey = (statusId: string, laneKey: string | null | undefined) =>
	laneKey === undefined ? statusId : JSON.stringify([laneKey, statusId]);
const keyOf = (info: ColumnInfo) => cellKey(info.status.id, info.laneKey);

/** What the board knows about its lanes (only a board with lanes has them). */
export interface DndLanes {
	/** The name a lane is read by: "Ana Pérez", "Sin épica". */
	label(key: string | null): string;
	/** Why `task` cannot go to the lane `key` (said out loud), or null when it can. */
	refusal(task: TaskSummaryDTO, key: string | null): string | null;
	/**
	 * Lanes closed to `task` altogether (another project's): while it is in the air their cells take
	 * no drop, the keyboard passes them by and they say why. Null when the lane is open to it.
	 */
	closed?(task: TaskSummaryDTO, key: string | null): string | null;
}

interface BoardDndState {
	/** Whoever can move tasks here can drag them. */
	enabled: boolean;
	manual: boolean;
	/** Where the dragged card would land, or null when nothing would change. */
	drop: DropTarget | null;
	register(info: ColumnInfo): () => void;
	/** While a card is in the air: why the lane `key` takes nothing from it (null: it is open). */
	closed(key: string | null | undefined): string | null;
}

const Dnd = createContext<BoardDndState>({
	enabled: false,
	manual: true,
	drop: null,
	register: () => () => {},
	closed: () => null,
});

/** The cards do not make room for the dragged one: a gap shows where it will land instead. */
const keepStill: SortingStrategy = () => null;

const centerOf = (r: {
	left: number;
	top: number;
	width: number;
	height: number;
}) => ({
	x: r.left + r.width / 2,
	y: r.top + r.height / 2,
});

/**
 * Which card or column the dragged card is over: the lane the point is in by height, then the
 * column of that lane it is in (a little leeway covers the gaps between lanes and columns), then in
 * that column the card whose rows it is in, or the nearest card. A column with no cards on screen
 * (empty, folded) answers for itself. A board without lanes is one lane as tall as its columns.
 */
export const boardCollisions: CollisionDetection = (args) => {
	if (isColumnDrag(args.active)) return columnCollisions(args);
	const {
		droppableContainers,
		droppableRects,
		pointerCoordinates,
		collisionRect,
	} = args;
	const point =
		pointerCoordinates ?? (collisionRect ? centerOf(collisionRect) : null);
	if (!point) return [];
	interface Entry {
		container: DroppableContainer;
		statusId: string;
		laneKey: string | null | undefined;
		rect: { left: number; right: number; top: number; bottom: number };
	}
	const lanes = new Map<string, Entry[]>();
	const cards: Entry[] = [];
	for (const container of droppableContainers) {
		const rect = droppableRects.get(container.id);
		const data = container.data.current as
			| { type?: string; statusId?: string; laneKey?: string | null }
			| undefined;
		// A column's heading takes only a column (see `columnCollisions`).
		if (!rect || !data?.statusId || data.type === COLUMN_HEAD) continue;
		const entry = {
			container,
			statusId: data.statusId,
			laneKey: data.laneKey,
			rect,
		};
		if (data.type !== "column") {
			cards.push(entry);
			continue;
		}
		const lane = cellKey("", data.laneKey);
		lanes.set(lane, [...(lanes.get(lane) ?? []), entry]);
	}
	// The lane whose height holds the point, or the nearest within 40 px.
	let columns: Entry[] | undefined;
	let off = 40;
	for (const entries of lanes.values()) {
		const top = Math.min(...entries.map((c) => c.rect.top));
		const bottom = Math.max(...entries.map((c) => c.rect.bottom));
		const away = Math.max(top - point.y, point.y - bottom, 0);
		if (away <= off) {
			columns = entries;
			off = away;
		}
	}
	if (!columns) return [];
	let column: Entry | undefined;
	let gap = 24;
	for (const entry of columns) {
		const away = Math.max(
			entry.rect.left - point.x,
			point.x - entry.rect.right,
			0,
		);
		if (away <= gap) {
			column = entry;
			gap = away;
		}
	}
	if (!column) return [];
	let best = column;
	let near = Number.POSITIVE_INFINITY;
	for (const card of cards) {
		if (!sameCell(card, column)) continue;
		const away = Math.max(
			card.rect.top - point.y,
			point.y - card.rect.bottom,
			0,
		);
		if (away < near) {
			near = away;
			best = card;
		}
	}
	return [
		{
			id: best.container.id,
			data: { droppableContainer: best.container, value: near },
		},
	];
};

/** The kind of a column's heading for dnd-kit: it is dragged, and other columns are dropped on it. */
const COLUMN_HEAD = "columnHead";
/** The id of a column's heading, as a thing to drag and as a place to drop on. */
export const columnHeadId = (statusId: string) => `column-head:${statusId}`;
const isColumnDrag = (active: Active | null | undefined) =>
	(active?.data.current as { type?: string } | undefined)?.type === COLUMN_HEAD;
const statusIdOf = (item: { data: { current?: unknown } } | null) =>
	(item?.data.current as { statusId?: string } | undefined)?.statusId;

/**
 * Which column a dragged column is over: the heading whose width holds the point (a little leeway
 * covers the gaps between them), whatever its height, so the column's body counts too.
 */
const columnCollisions: CollisionDetection = ({
	droppableContainers,
	droppableRects,
	pointerCoordinates,
	collisionRect,
}) => {
	const point =
		pointerCoordinates ?? (collisionRect ? centerOf(collisionRect) : null);
	if (!point) return [];
	let best: DroppableContainer | undefined;
	let gap = 24;
	for (const container of droppableContainers) {
		const rect = droppableRects.get(container.id);
		const data = container.data.current as { type?: string } | undefined;
		if (!rect || data?.type !== COLUMN_HEAD) continue;
		const away = Math.max(rect.left - point.x, point.x - rect.right, 0);
		if (away <= gap) {
			best = container;
			gap = away;
		}
	}
	return best
		? [{ id: best.id, data: { droppableContainer: best, value: gap } }]
		: [];
};

/** Where a dragged column would go, by the column it is over and the half of it. */
export interface ColumnDrop {
	/** The column it is over. */
	statusId: string;
	/** Its left or right half. */
	side: "before" | "after";
	/**
	 * `move`: it would go after `afterStatusId` (null: first); `stays`: that is where it is;
	 * `refused`: a column of another group, where it may not go.
	 */
	kind: "move" | "stays" | "refused";
	afterStatusId: string | null;
}

/**
 * Where dropping the column `movingId` over the column `overId` (on its `side`) would put it, in a
 * board ordered as `order`. It moves only within its group: over another group it is refused.
 */
export function columnDropOf(
	order: readonly StatusDTO[],
	movingId: string,
	overId: string,
	side: ColumnDrop["side"],
): ColumnDrop | null {
	const moving = order.find((s) => s.id === movingId);
	const target = order.find((s) => s.id === overId);
	if (!moving || !target) return null;
	const base = { statusId: target.id, side };
	if (target.category !== moving.category)
		return { ...base, kind: "refused", afterStatusId: null };
	const others = order.filter((s) => s.id !== moving.id);
	const at = others.findIndex((s) => s.id === target.id);
	const afterStatusId =
		side === "after" ? target.id : (others[at - 1]?.id ?? null);
	const now = order[order.indexOf(moving) - 1]?.id ?? null;
	return {
		...base,
		kind: target.id === moving.id || afterStatusId === now ? "stays" : "move",
		afterStatusId,
	};
}

interface ColumnDndState {
	/** Whoever manages the project's statuses can drag its columns. */
	enabled: boolean;
	/** Where the dragged column would go (a place to show, or a refusal), or null. */
	drop: ColumnDrop | null;
}

const ColumnDnd = createContext<ColumnDndState>({ enabled: false, drop: null });

// The sensors' options are the same objects at every draw: dnd-kit builds each card's listeners
// from them, and new ones would draw every card again whenever the board draws.
const MOUSE_OPTIONS = { activationConstraint: { distance: MOUSE_DISTANCE } };
const TOUCH_OPTIONS = {
	activationConstraint: { delay: TOUCH_DELAY, tolerance: TOUCH_TOLERANCE },
};
const keyboardOptions = (scrollBehavior: ScrollBehavior) => ({
	keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
	coordinateGetter: boardKeyboardCoordinates,
	scrollBehavior,
});
const KEYBOARD_OPTIONS = keyboardOptions("smooth");
const KEYBOARD_OPTIONS_REDUCED = keyboardOptions("auto");

function useSensorsFor() {
	const reduced =
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	return useSensors(
		useSensor(MouseSensor, MOUSE_OPTIONS),
		useSensor(TouchSensor, TOUCH_OPTIONS),
		useSensor(
			KeyboardSensor,
			reduced ? KEYBOARD_OPTIONS_REDUCED : KEYBOARD_OPTIONS,
		),
	);
}

/**
 * Drag and drop for the board, with the mouse, a finger (after a short press) and the keyboard
 * (Space lifts, arrows choose the place, Space drops, Escape cancels, each step announced). It
 * shows a copy of the card under the pointer and a gap where it would land, and a drop asks the
 * board's `move`, the same optimistic path as the "Mover" menu.
 */
export function BoardDnd({
	mover,
	statuses,
	sort,
	lookups,
	lanes,
	children,
}: {
	mover: BoardMover;
	statuses: readonly StatusDTO[];
	sort: TaskSort;
	lookups: TaskLookups;
	/** Set on a board with lanes: its cells are the places, and they are read with the lane's name. */
	lanes?: DndLanes;
	children: ReactNode;
}) {
	const t = useT();
	const sensors = useSensorsFor();
	const manual = isManualOrder(sort);
	const infos = useRef(new Map<string, ColumnInfo>());
	const [activeId, setActiveId] = useState<string | null>(null);
	const [drop, setDrop] = useState<DropTarget | null>(null);
	// A column's heading in the air (only where the column tools are: see `useColumnTools`).
	const tools = useColumnTools();
	const [activeColumn, setActiveColumn] = useState<string | null>(null);
	const [columnDrop, setColumnDrop] = useState<ColumnDrop | null>(null);
	/** What "over" last said, so lifting is not talked over by "over where it already is". */
	const lastOver = useRef<string | null>(null);

	const register = useCallback((info: ColumnInfo) => {
		const key = keyOf(info);
		infos.current.set(key, info);
		return () => {
			if (infos.current.get(key) === info) infos.current.delete(key);
		};
	}, []);
	const hasLanes = lanes !== undefined;
	const columns = useCallback(
		(): DropColumn[] =>
			hasLanes
				? // The cells on screen (a folded lane has none).
					[...infos.current.values()].map((info) => ({
						statusId: info.status.id,
						laneKey: info.laneKey ?? null,
						taskIds: info.tasks.map((task) => task.id),
					}))
				: statuses.map((s) => ({
						statusId: s.id,
						taskIds:
							infos.current.get(s.id)?.tasks.map((task) => task.id) ?? [],
					})),
		[statuses, hasLanes],
	);
	const find = useCallback((id: string) => {
		for (const info of infos.current.values()) {
			const at = info.tasks.findIndex((task) => task.id === id);
			const task = info.tasks[at];
			if (task) return { task, info, at };
		}
		return null;
	}, []);

	const { placeless: isPlaceless } = mover;
	/** Where dropping now would put the card; null when it would stay (or there is nowhere). */
	const resolve = useCallback(
		(active: Active, over: Over | null, pointerY: number | null) => {
			if (!over) return null;
			const translated = active.rect.current.translated;
			const y =
				pointerY ?? (translated ? centerOf(translated).y : over.rect.top);
			const position: DropPosition =
				y < over.rect.top + over.rect.height / 2 ? "top" : "bottom";
			const id = String(active.id);
			const cols = columns();
			const target = dropTarget(cols, String(over.id), position, id);
			if (!target) return null;
			const origin = cols.find((c) => c.taskIds.includes(id));
			const same = manual
				? isSamePlace(cols, id, target)
				: origin !== undefined &&
					sameCell(origin, {
						statusId: target.toStatusId,
						laneKey: target.toLaneKey,
					});
			// A lane this card cannot go to: no gap, no move, and the reason is said.
			const task = find(id)?.task;
			const blocked =
				lanes &&
				task &&
				target.toLaneKey !== undefined &&
				origin?.laneKey !== target.toLaneKey
					? lanes.refusal(task, target.toLaneKey)
					: null;
			// The workspace's board orders a card only next to cards of its own project: with none
			// in its column, no gap, no move, and that is said.
			const placeless =
				!same && !blocked && task
					? isPlaceless(task, target.toStatusId, target.toLaneKey)
					: false;
			return { target, same, blocked, placeless };
		},
		[columns, manual, lanes, find, isPlaceless],
	);
	const pointerYOf = (event: DragMoveEvent | DragOverEvent | DragEndEvent) => {
		const start = event.activatorEvent
			? getEventCoordinates(event.activatorEvent)
			: null;
		return start ? start.y + event.delta.y : null;
	};
	/** Where dropping the dragged column now would put it, by the half of the column it is over. */
	const resolveColumn = useCallback(
		(active: Active, over: Over | null, pointerX: number | null) => {
			const movingId = statusIdOf(active);
			const overId = statusIdOf(over);
			if (!tools || !over || !movingId || !overId) return null;
			const translated = active.rect.current.translated;
			const x =
				pointerX ?? (translated ? centerOf(translated).x : over.rect.left);
			const side =
				x < over.rect.left + over.rect.width / 2 ? "before" : "after";
			return columnDropOf(tools.statuses, movingId, overId, side);
		},
		[tools],
	);
	const pointerXOf = (event: DragMoveEvent | DragOverEvent | DragEndEvent) => {
		const start = event.activatorEvent
			? getEventCoordinates(event.activatorEvent)
			: null;
		return start ? start.x + event.delta.x : null;
	};

	// What others do to the project waits while a card is in the air (see `BoardMover.hold`).
	const releaseHold = useRef<(() => void) | null>(null);
	const stopHolding = () => {
		releaseHold.current?.();
		releaseHold.current = null;
	};
	useEffect(() => () => releaseHold.current?.(), []);
	const onDragStart = (event: DragStartEvent) => {
		if (isColumnDrag(event.active)) {
			setActiveColumn(statusIdOf(event.active) ?? null);
			setColumnDrop(null);
			return;
		}
		stopHolding();
		releaseHold.current = mover.hold(find(String(event.active.id))?.task);
		setActiveId(String(event.active.id));
		setDrop(null);
	};
	/** Runs on every move, and when the card comes over something else (that move still sees the old one). */
	const onDragMove = (event: DragMoveEvent | DragOverEvent) => {
		if (isColumnDrag(event.active)) {
			const found = resolveColumn(event.active, event.over, pointerXOf(event));
			const next = found && found.kind !== "stays" ? found : null;
			setColumnDrop((prev) =>
				prev?.statusId === next?.statusId &&
				prev?.side === next?.side &&
				prev?.kind === next?.kind
					? prev
					: next,
			);
			return;
		}
		const found = resolve(event.active, event.over, pointerYOf(event));
		const next =
			found && !found.same && !found.blocked && !found.placeless
				? found.target
				: null;
		setDrop((prev) =>
			prev?.toStatusId === next?.toStatusId &&
			prev?.toLaneKey === next?.toLaneKey &&
			prev?.afterTaskId === next?.afterTaskId
				? prev
				: next,
		);
	};
	const finish = () => {
		setActiveId(null);
		setDrop(null);
		setActiveColumn(null);
		setColumnDrop(null);
		stopHolding();
	};
	/** A column lands where it was shown; over another group it stays, and a toast says why. */
	const dropColumn = (event: DragEndEvent, tools: ColumnTools) => {
		const found = resolveColumn(event.active, event.over, pointerXOf(event));
		const moving = tools.statuses.find(
			(s) => s.id === statusIdOf(event.active),
		);
		if (found && moving) {
			if (found.kind === "move")
				tools.move(moving, found.afterStatusId).catch(() => {});
			else if (found.kind === "refused") tools.refuse(moving);
		}
		finish();
	};
	const onDragEnd = (event: DragEndEvent) => {
		if (isColumnDrag(event.active))
			return tools ? dropColumn(event, tools) : finish();
		const found = resolve(event.active, event.over, pointerYOf(event));
		const task = find(String(event.active.id))?.task;
		if (!found || found.same || found.blocked || found.placeless || !task)
			return finish();
		// Without the manual order nothing says "where": the status only, as the "Mover" menu does.
		// A keyboard drop keeps the focus on the card; a drag announces its own drop.
		// The move holds the project by itself before the drag lets go.
		mover.move(
			task,
			found.target.toStatusId,
			manual ? found.target.afterTaskId : null,
			{
				focus: event.activatorEvent instanceof KeyboardEvent ? "card" : "none",
				silent: true,
				...(found.target.toLaneKey !== undefined
					? { lane: found.target.toLaneKey }
					: {}),
			},
		);
		finish();
	};

	const announcements = useMemo<Announcements>(() => {
		/** A column by its name; a cell by its column and its lane ("En curso · Ana Pérez"). */
		const placeName = (statusId: string, laneKey?: string | null) => {
			const status =
				infos.current.get(cellKey(statusId, laneKey))?.status.name ??
				statuses.find((s) => s.id === statusId)?.name ??
				"";
			return lanes && laneKey !== undefined
				? t("board.lanes.cell", { status, lane: lanes.label(laneKey) })
				: status;
		};
		const where = (active: Active, over: Over | null) => {
			const found = find(String(active.id));
			const ref = found?.task.ref ?? "";
			const resolved = resolve(active, over, null);
			if (!resolved) return { ref, resolved: null } as const;
			const { target } = resolved;
			const others = (
				infos.current.get(cellKey(target.toStatusId, target.toLaneKey))
					?.tasks ?? []
			).filter((task) => task.id !== String(active.id));
			const before = target.afterTaskId
				? others.findIndex((task) => task.id === target.afterTaskId) + 1
				: 0;
			return {
				ref,
				resolved,
				status: placeName(target.toStatusId, target.toLaneKey),
				position: before + 1,
				total: others.length + 1,
			} as const;
		};
		const overText = (
			ref: string,
			status: string,
			position: number,
			total: number,
		) =>
			manual
				? t("board.dnd.over", { ref, status, position, total })
				: t("board.dnd.overStatus", { ref, status });
		const blockedText = (ref: string, place: string, reason: string) =>
			t("board.lanes.blocked", { ref, place, reason });
		const placelessText = (ref: string, status: string) =>
			t("board.ownProjectOnly", { ref, status });
		const over = ({ active, over }: { active: Active; over: Over | null }) => {
			const w = where(active, over);
			const text = !w.resolved
				? t("board.dnd.outside", { ref: w.ref })
				: w.resolved.blocked
					? blockedText(w.ref, w.status, w.resolved.blocked)
					: w.resolved.placeless
						? placelessText(w.ref, w.status)
						: overText(w.ref, w.status, w.position, w.total);
			if (text === lastOver.current) return undefined;
			lastOver.current = text;
			return text;
		};
		/** What is said while a column is in the air (see `columnDropOf`). */
		const column = tools
			? (() => {
					const nameOf = (id: string | undefined) =>
						tools.statuses.find((s) => s.id === id)?.name ?? "";
					const groupOf = (id: string | undefined) => {
						const status = tools.statuses.find((s) => s.id === id);
						return status ? tools.groupOf(status) : "";
					};
					const say = (
						active: Active,
						over: Over | null,
						done: boolean,
					): string => {
						const id = statusIdOf(active);
						const name = nameOf(id);
						const found = resolveColumn(active, over, null);
						if (!found) return t("board.columns.dnd.outside", { name });
						const target = nameOf(found.statusId);
						if (found.kind === "refused")
							return done
								? t("board.columns.dnd.returned", { name, group: groupOf(id) })
								: t("board.columns.dnd.refused", {
										name,
										target,
										group: groupOf(id),
									});
						if (found.kind === "stays")
							return done
								? t("board.columns.dnd.cancelled", { name })
								: t("board.columns.dnd.stays", { name });
						if (done)
							return t(
								found.side === "before"
									? "board.columns.dnd.droppedBefore"
									: "board.columns.dnd.droppedAfter",
								{ name, target },
							);
						return t(
							found.side === "before"
								? "board.columns.dnd.before"
								: "board.columns.dnd.after",
							{ name, target },
						);
					};
					return { nameOf, say };
				})()
			: null;
		const columnOver = (active: Active, over: Over | null) => {
			const text = column?.say(active, over, false);
			if (text === undefined || text === lastOver.current) return undefined;
			lastOver.current = text;
			return text;
		};
		return {
			onDragStart({ active }) {
				if (isColumnDrag(active)) {
					const name = column?.nameOf(statusIdOf(active)) ?? "";
					lastOver.current = t("board.columns.dnd.stays", { name });
					return t("board.columns.dnd.pickedUp", { name });
				}
				const found = find(String(active.id));
				if (!found) return undefined;
				const { ref } = found.task;
				const status = placeName(found.info.status.id, found.info.laneKey);
				lastOver.current = overText(
					ref,
					status,
					found.at + 1,
					found.info.tasks.length,
				);
				return manual
					? t("board.dnd.pickedUp", {
							ref,
							status,
							position: found.at + 1,
							total: found.info.tasks.length,
						})
					: t("board.dnd.pickedUpStatus", { ref, status });
			},
			// A move still sees the card's previous "over" for one step: it only refines a place.
			onDragMove: (event) =>
				!event.over
					? undefined
					: isColumnDrag(event.active)
						? columnOver(event.active, event.over)
						: over(event),
			onDragOver: (event) =>
				isColumnDrag(event.active)
					? columnOver(event.active, event.over)
					: over(event),
			onDragEnd({ active, over }) {
				if (isColumnDrag(active)) return column?.say(active, over, true);
				const w = where(active, over);
				if (!w.resolved) return t("board.dnd.outside", { ref: w.ref });
				// Nothing moved: the reason again.
				if (w.resolved.blocked)
					return blockedText(w.ref, w.status, w.resolved.blocked);
				if (w.resolved.placeless) return placelessText(w.ref, w.status);
				return manual
					? t("board.dnd.dropped", {
							ref: w.ref,
							status: w.status,
							position: w.position,
							total: w.total,
						})
					: t("board.dnd.droppedStatus", { ref: w.ref, status: w.status });
			},
			onDragCancel({ active }) {
				if (isColumnDrag(active))
					return t("board.columns.dnd.cancelled", {
						name: column?.nameOf(statusIdOf(active)) ?? "",
					});
				const found = find(String(active.id));
				return t("board.dnd.cancelled", {
					ref: found?.task.ref ?? "",
					status: found
						? placeName(found.info.status.id, found.info.laneKey)
						: "",
				});
			},
		};
	}, [find, resolve, resolveColumn, tools, manual, statuses, lanes, t]);

	const active = activeId ? find(activeId)?.task : undefined;
	const closed = useCallback(
		(key: string | null | undefined) =>
			active && lanes?.closed && key !== undefined
				? lanes.closed(active, key)
				: null,
		[active, lanes],
	);
	const state = useMemo<BoardDndState>(
		() => ({ enabled: mover.canMove, manual, drop, register, closed }),
		[mover.canMove, manual, drop, register, closed],
	);
	const columnState = useMemo<ColumnDndState>(
		() => ({ enabled: tools !== null, drop: columnDrop }),
		[tools, columnDrop],
	);
	const liftedColumn = activeColumn
		? tools?.statuses.find((s) => s.id === activeColumn)
		: undefined;
	return (
		<DndContext
			sensors={sensors}
			collisionDetection={boardCollisions}
			onDragStart={onDragStart}
			onDragMove={onDragMove}
			onDragOver={onDragMove}
			onDragEnd={onDragEnd}
			onDragCancel={finish}
			accessibility={{
				announcements,
				screenReaderInstructions: { draggable: t("board.dnd.instructions") },
			}}
		>
			<Dnd.Provider value={state}>
				<ColumnDnd.Provider value={columnState}>{children}</ColumnDnd.Provider>
			</Dnd.Provider>
			<DragOverlay dropAnimation={null}>
				{liftedColumn && tools ? (
					// A picture of the column's heading; over another group it says where it may go.
					<div
						className={styles.columnOverlay}
						style={colorVars(liftedColumn.color)}
						aria-hidden="true"
						inert
						data-column-overlay=""
					>
						<span className={styles.columnOverlayName}>
							<span className={styles.dot} />
							<span className={styles.columnName}>{liftedColumn.name}</span>
						</span>
						{columnDrop?.kind === "refused" ? (
							<span className={styles.columnOverlayNote}>
								{t("board.columns.dnd.only", {
									group: tools.groupOf(liftedColumn),
								})}
							</span>
						) : null}
					</div>
				) : active ? (
					// A picture of the card, not a second task: hidden from readers, nothing focusable.
					<ul className={styles.overlay} aria-hidden="true" inert>
						<TaskCard
							task={active}
							lookups={lookups}
							data-overlay={active.id}
							data-task-id={undefined}
						/>
					</ul>
				) : null}
			</DragOverlay>
		</DndContext>
	);
}

/**
 * A column's heading as something to drag, for whoever manages the statuses: pressed with the
 * mouse (6 px) or a finger (200 ms), never the keyboard, which moves a column with its menu. It is
 * also where other columns are dropped. Spread `listeners` on the heading and give it `ref`;
 * `drop` says whether a dragged column would land on its left or right, or is refused there.
 */
export function useColumnDrag(statusId: string) {
	const { enabled, drop } = useContext(ColumnDnd);
	const id = columnHeadId(statusId);
	const data = useMemo(() => ({ type: COLUMN_HEAD, statusId }), [statusId]);
	const drag = useDraggable({ id, data, disabled: !enabled });
	const target = useDroppable({ id, data, disabled: !enabled });
	const { setNodeRef: setDragRef, listeners } = drag;
	const { setNodeRef: setDropRef } = target;
	const ref = useCallback(
		(node: HTMLElement | null) => {
			setDragRef(node);
			setDropRef(node);
		},
		[setDragRef, setDropRef],
	);
	const pointer = useMemo(() => {
		if (!enabled || !listeners) return {};
		const { onKeyDown: _keyboard, ...rest } = listeners;
		return Object.fromEntries(
			Object.entries(rest).map(([name, handler]) => [
				name,
				(event: SyntheticEvent<HTMLElement>) => {
					// Only a press on the heading itself: not in its menu (drawn in a portal, its events
					// still reach here) nor on a control marked `data-no-column-drag`.
					const at = event.target as Element;
					if (
						!event.currentTarget.contains(at) ||
						at.closest("[data-no-column-drag]")
					)
						return;
					(handler as (e: SyntheticEvent) => void)(event);
				},
			]),
		);
	}, [enabled, listeners]);
	const here = drop?.statusId === statusId ? drop : null;
	return {
		enabled,
		ref,
		listeners: pointer,
		dragging: drag.isDragging,
		drop: here ? (here.kind === "refused" ? "refused" : here.side) : undefined,
	};
}

/**
 * What a column needs of the board: it is a place to drop (so an empty or folded one can be
 * dropped on), it tells the board its cards, and it opens when something is held over it while
 * folded. Spread `props` on the column's element and give it `ref`.
 */
export function useColumnDnd({
	status,
	laneKey,
	tasks,
	open,
	setOpen,
	droppable = true,
}: {
	status: Pick<StatusDTO, "id" | "name">;
	/** The lane of a cell; left out for a column of a board without lanes. */
	laneKey?: string | null;
	tasks: readonly TaskSummaryDTO[];
	open: boolean;
	setOpen(open: boolean): void;
	/** False where nothing may be dropped ("Otros"): its cards can still be lifted. */
	droppable?: boolean;
}) {
	const dnd = useContext(Dnd);
	// Another project's lane, while one of the cards is in the air: no drop, and it says why.
	const closed = dnd.closed(laneKey);
	const { setNodeRef } = useDroppable({
		id: columnDropId(status.id, laneKey),
		data:
			laneKey === undefined
				? { type: "column", statusId: status.id }
				: { type: "column", statusId: status.id, laneKey },
		disabled: !dnd.enabled || !droppable || closed !== null,
	});
	const { register } = dnd;
	useEffect(
		() =>
			register({
				status: { id: status.id, name: status.name },
				...(laneKey === undefined ? {} : { laneKey }),
				tasks,
			}),
		[register, status.id, status.name, laneKey, tasks],
	);
	const targeted =
		dnd.drop?.toStatusId === status.id && dnd.drop.toLaneKey === laneKey;
	useEffect(() => {
		if (!targeted || open) return;
		const timer = setTimeout(() => setOpen(true), UNFOLD_DELAY);
		return () => clearTimeout(timer);
	}, [targeted, open, setOpen]);
	return {
		ref: setNodeRef,
		props: {
			"data-drop-target": targeted || undefined,
			"aria-disabled": closed !== null || undefined,
			"data-closed": closed !== null || undefined,
		},
		closed,
	};
}

/** Wraps the cards of a column so they can be dragged and dropped between. */
export function ColumnCards({
	tasks,
	children,
}: {
	tasks: readonly TaskSummaryDTO[];
	children: ReactNode;
}) {
	const ids = useMemo(() => tasks.map((task) => task.id), [tasks]);
	return (
		<SortableContext items={ids} strategy={keepStill}>
			{children}
		</SortableContext>
	);
}

/** The gap where the dragged card would land, when that is `afterTaskId` of `statusId` (in `laneKey`). */
export function DropGap({
	statusId,
	laneKey,
	afterTaskId,
}: {
	statusId: string;
	laneKey?: string | null;
	afterTaskId: string | null;
}) {
	const { drop, manual } = useContext(Dnd);
	if (
		!manual ||
		drop?.toStatusId !== statusId ||
		drop.toLaneKey !== laneKey ||
		drop.afterTaskId !== afterTaskId
	)
		return null;
	return <li className={styles.dropGap} aria-hidden="true" />;
}

interface DraggableCardProps {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	/** Its callbacks must reach the board's latest state (see `liveMoveControl`): a card is not drawn again for them. */
	move: MoveControl | undefined;
	/** The lane of the cell the card is in; left out on a board without lanes. */
	laneKey?: string | null;
	columnKey: string;
}

/**
 * A card that can be dragged when the person can move it, a plain one otherwise. `columnKey` is the
 * column it is drawn in (its status, or on the workspace's board its category). A move draws again
 * only the cards whose data changed, not the hundreds around them (spec 10: a move shows in < 100 ms).
 */
export const DraggableCard = memo(function DraggableCard({
	task,
	lookups,
	move,
	laneKey,
	columnKey,
}: DraggableCardProps) {
	const { enabled } = useContext(Dnd);
	if (!enabled || !move)
		return <TaskCard task={task} lookups={lookups} move={move} />;
	return (
		<SortableCard
			task={task}
			lookups={lookups}
			move={move}
			laneKey={laneKey}
			columnKey={columnKey}
		/>
	);
}, sameCard);

function sameCard(a: DraggableCardProps, b: DraggableCardProps): boolean {
	return (
		sameTask(a.task, b.task) &&
		a.lookups === b.lookups &&
		a.laneKey === b.laneKey &&
		a.columnKey === b.columnKey &&
		sameMoveControl(a.move, b.move)
	);
}

function SortableCard({
	task,
	lookups,
	move,
	laneKey,
	columnKey,
}: {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	move: MoveControl;
	laneKey: string | null | undefined;
	columnKey: string;
}) {
	const t = useT();
	const { attributes, listeners, setNodeRef, isDragging } = useSortable({
		id: task.id,
		data:
			laneKey === undefined
				? { type: "card", statusId: columnKey }
				: { type: "card", statusId: columnKey, laneKey },
		// A card whose move is on its way cannot be lifted again, but others can land next to it.
		disabled: { draggable: move.pending, droppable: false },
		attributes: { roleDescription: t("board.dnd.role") },
		animateLayoutChanges: () => false,
		transition: null,
	});
	// The card is a list item with a hint, not a button inside the list. Both are kept from one draw
	// to the next while dnd-kit's are, so a card that did not change is not drawn again.
	const aria = useMemo(() => {
		const { role: _role, "aria-pressed": _pressed, ...rest } = attributes;
		return rest;
	}, [attributes]);
	// The "Mover" menu is drawn in a portal, but React events still reach the card through it:
	// only what happens inside the card itself may lift it.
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
		<TaskCard
			task={task}
			lookups={lookups}
			move={move}
			ref={setNodeRef}
			{...aria}
			{...own}
			data-dragging={isDragging || undefined}
			onDragStart={noLinkDrag}
		/>
	);
}

/** The title link would start the browser's own link drag, which takes the pointer away. */
function noLinkDrag(event: DragEvent<HTMLLIElement>) {
	event.preventDefault();
}
