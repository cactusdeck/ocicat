import type {
	StatusDTO,
	TaskSort,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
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
import {
	createContext,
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
import type { TaskLookups } from "../tasks/TaskRow";
import styles from "./Board.module.css";
import { boardKeyboardCoordinates } from "./boardKeyboard";
import {
	columnDropId,
	type DropColumn,
	type DropPosition,
	type DropTarget,
	dropTarget,
	isSamePlace,
} from "./dropTarget";
import type { MoveControl } from "./MoveMenu";
import { type BoardMover, isManualOrder } from "./moveCache";
import { TaskCard } from "./TaskCard";

export { type DropTarget, dropTarget } from "./dropTarget";

/** A mouse must move this far before it is a drag; less is a click on the card. */
export const MOUSE_DISTANCE = 6;
/** A finger must rest this long before it is a drag; moving earlier is the page scrolling. */
export const TOUCH_DELAY = 200;
const TOUCH_TOLERANCE = 5;
/** Held this long over a folded column, it opens. */
export const UNFOLD_DELAY = 600;

/** What a column tells the board about itself, for the announcements and for finding a card. */
interface ColumnInfo {
	status: Pick<StatusDTO, "id" | "name">;
	tasks: readonly TaskSummaryDTO[];
}

interface BoardDndState {
	/** Whoever can move tasks here can drag them. */
	enabled: boolean;
	manual: boolean;
	/** Where the dragged card would land, or null when nothing would change. */
	drop: DropTarget | null;
	register(info: ColumnInfo): () => void;
}

const Dnd = createContext<BoardDndState>({
	enabled: false,
	manual: true,
	drop: null,
	register: () => () => {},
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
 * Which card or column the dragged card is over: the column the point is in (a little leeway
 * covers the gaps between columns), then in that column the card whose rows it is in, or the
 * nearest card. A column with no cards on screen (empty, folded) answers for itself.
 */
export const boardCollisions: CollisionDetection = ({
	droppableContainers,
	droppableRects,
	pointerCoordinates,
	collisionRect,
}) => {
	const point =
		pointerCoordinates ?? (collisionRect ? centerOf(collisionRect) : null);
	if (!point) return [];
	interface Entry {
		container: DroppableContainer;
		statusId: string;
		rect: { left: number; right: number; top: number; bottom: number };
	}
	const columns: Entry[] = [];
	const cards: Entry[] = [];
	for (const container of droppableContainers) {
		const rect = droppableRects.get(container.id);
		const data = container.data.current as
			| { type?: string; statusId?: string }
			| undefined;
		if (!rect || !data?.statusId) continue;
		(data.type === "column" ? columns : cards).push({
			container,
			statusId: data.statusId,
			rect,
		});
	}
	if (columns.length === 0) return [];
	const top = Math.min(...columns.map((c) => c.rect.top));
	const bottom = Math.max(...columns.map((c) => c.rect.bottom));
	if (point.y < top - 40 || point.y > bottom + 40) return [];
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
		if (card.statusId !== column.statusId) continue;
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

function useSensorsFor() {
	const reduced =
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	return useSensors(
		useSensor(MouseSensor, {
			activationConstraint: { distance: MOUSE_DISTANCE },
		}),
		useSensor(TouchSensor, {
			activationConstraint: { delay: TOUCH_DELAY, tolerance: TOUCH_TOLERANCE },
		}),
		useSensor(KeyboardSensor, {
			keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
			coordinateGetter: boardKeyboardCoordinates,
			scrollBehavior: reduced ? "auto" : "smooth",
		}),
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
	children,
}: {
	mover: BoardMover;
	statuses: readonly StatusDTO[];
	sort: TaskSort;
	lookups: TaskLookups;
	children: ReactNode;
}) {
	const t = useT();
	const sensors = useSensorsFor();
	const manual = isManualOrder(sort);
	const infos = useRef(new Map<string, ColumnInfo>());
	const [activeId, setActiveId] = useState<string | null>(null);
	const [drop, setDrop] = useState<DropTarget | null>(null);
	/** What "over" last said, so lifting is not talked over by "over where it already is". */
	const lastOver = useRef<string | null>(null);

	const register = useCallback((info: ColumnInfo) => {
		infos.current.set(info.status.id, info);
		return () => {
			if (infos.current.get(info.status.id) === info)
				infos.current.delete(info.status.id);
		};
	}, []);
	const columns = useCallback(
		(): DropColumn[] =>
			statuses.map((s) => ({
				statusId: s.id,
				taskIds: infos.current.get(s.id)?.tasks.map((task) => task.id) ?? [],
			})),
		[statuses],
	);
	const find = useCallback((id: string) => {
		for (const info of infos.current.values()) {
			const at = info.tasks.findIndex((task) => task.id === id);
			const task = info.tasks[at];
			if (task) return { task, info, at };
		}
		return null;
	}, []);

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
				: origin?.statusId === target.toStatusId;
			return { target, same };
		},
		[columns, manual],
	);
	const pointerYOf = (event: DragMoveEvent | DragOverEvent | DragEndEvent) => {
		const start = event.activatorEvent
			? getEventCoordinates(event.activatorEvent)
			: null;
		return start ? start.y + event.delta.y : null;
	};

	// What others do to the project waits while a card is in the air (see `BoardMover.hold`).
	const releaseHold = useRef<(() => void) | null>(null);
	const stopHolding = () => {
		releaseHold.current?.();
		releaseHold.current = null;
	};
	useEffect(() => () => releaseHold.current?.(), []);
	const onDragStart = (event: DragStartEvent) => {
		stopHolding();
		releaseHold.current = mover.hold();
		setActiveId(String(event.active.id));
		setDrop(null);
	};
	/** Runs on every move, and when the card comes over something else (that move still sees the old one). */
	const onDragMove = (event: DragMoveEvent | DragOverEvent) => {
		const found = resolve(event.active, event.over, pointerYOf(event));
		const next = found && !found.same ? found.target : null;
		setDrop((prev) =>
			prev?.toStatusId === next?.toStatusId &&
			prev?.afterTaskId === next?.afterTaskId
				? prev
				: next,
		);
	};
	const finish = () => {
		setActiveId(null);
		setDrop(null);
		stopHolding();
	};
	const onDragEnd = (event: DragEndEvent) => {
		const found = resolve(event.active, event.over, pointerYOf(event));
		const task = find(String(event.active.id))?.task;
		if (!found || found.same || !task) return finish();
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
			},
		);
		finish();
	};

	const announcements = useMemo<Announcements>(() => {
		const statusName = (id: string) =>
			infos.current.get(id)?.status.name ??
			statuses.find((s) => s.id === id)?.name ??
			"";
		const where = (active: Active, over: Over | null) => {
			const found = find(String(active.id));
			const ref = found?.task.ref ?? "";
			const resolved = resolve(active, over, null);
			if (!resolved) return { ref, resolved: null } as const;
			const { target } = resolved;
			const others = (infos.current.get(target.toStatusId)?.tasks ?? []).filter(
				(task) => task.id !== String(active.id),
			);
			const before = target.afterTaskId
				? others.findIndex((task) => task.id === target.afterTaskId) + 1
				: 0;
			return {
				ref,
				resolved,
				status: statusName(target.toStatusId),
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
		const over = ({ active, over }: { active: Active; over: Over | null }) => {
			const w = where(active, over);
			const text = w.resolved
				? overText(w.ref, w.status, w.position, w.total)
				: t("board.dnd.outside", { ref: w.ref });
			if (text === lastOver.current) return undefined;
			lastOver.current = text;
			return text;
		};
		return {
			onDragStart({ active }) {
				const found = find(String(active.id));
				if (!found) return undefined;
				const { ref } = found.task;
				const status = found.info.status.name;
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
			onDragMove: (event) => (event.over ? over(event) : undefined),
			onDragOver: over,
			onDragEnd({ active, over }) {
				const w = where(active, over);
				if (!w.resolved) return t("board.dnd.outside", { ref: w.ref });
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
				const found = find(String(active.id));
				return t("board.dnd.cancelled", {
					ref: found?.task.ref ?? "",
					status: found?.info.status.name ?? "",
				});
			},
		};
	}, [find, resolve, manual, statuses, t]);

	const state = useMemo<BoardDndState>(
		() => ({ enabled: mover.canMove, manual, drop, register }),
		[mover.canMove, manual, drop, register],
	);
	const active = activeId ? find(activeId)?.task : undefined;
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
			<Dnd.Provider value={state}>{children}</Dnd.Provider>
			<DragOverlay dropAnimation={null}>
				{active ? (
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
 * What a column needs of the board: it is a place to drop (so an empty or folded one can be
 * dropped on), it tells the board its cards, and it opens when something is held over it while
 * folded. Spread `props` on the column's element and give it `ref`.
 */
export function useColumnDnd({
	status,
	tasks,
	open,
	setOpen,
}: {
	status: Pick<StatusDTO, "id" | "name">;
	tasks: readonly TaskSummaryDTO[];
	open: boolean;
	setOpen(open: boolean): void;
}) {
	const dnd = useContext(Dnd);
	const { setNodeRef } = useDroppable({
		id: columnDropId(status.id),
		data: { type: "column", statusId: status.id },
		disabled: !dnd.enabled,
	});
	const { register } = dnd;
	useEffect(
		() => register({ status: { id: status.id, name: status.name }, tasks }),
		[register, status.id, status.name, tasks],
	);
	const targeted = dnd.drop?.toStatusId === status.id;
	useEffect(() => {
		if (!targeted || open) return;
		const timer = setTimeout(() => setOpen(true), UNFOLD_DELAY);
		return () => clearTimeout(timer);
	}, [targeted, open, setOpen]);
	return {
		ref: setNodeRef,
		props: { "data-drop-target": targeted || undefined },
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

/** The gap where the dragged card would land, when that is `afterTaskId` of `statusId`. */
export function DropGap({
	statusId,
	afterTaskId,
}: {
	statusId: string;
	afterTaskId: string | null;
}) {
	const { drop, manual } = useContext(Dnd);
	if (
		!manual ||
		drop?.toStatusId !== statusId ||
		drop.afterTaskId !== afterTaskId
	)
		return null;
	return <li className={styles.dropGap} aria-hidden="true" />;
}

/** A card that can be dragged when the person can move tasks, a plain one otherwise. */
export function DraggableCard({
	task,
	lookups,
	move,
}: {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	move: MoveControl | undefined;
}) {
	const { enabled } = useContext(Dnd);
	if (!enabled || !move)
		return <TaskCard task={task} lookups={lookups} move={move} />;
	return <SortableCard task={task} lookups={lookups} move={move} />;
}

function SortableCard({
	task,
	lookups,
	move,
}: {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	move: MoveControl;
}) {
	const t = useT();
	const { attributes, listeners, setNodeRef, isDragging } = useSortable({
		id: task.id,
		data: { type: "card", statusId: task.statusId },
		// A card whose move is on its way cannot be lifted again, but others can land next to it.
		disabled: { draggable: move.pending, droppable: false },
		attributes: { roleDescription: t("board.dnd.role") },
		animateLayoutChanges: () => false,
		transition: null,
	});
	// The card is a list item with a hint, not a button inside the list.
	const { role: _role, "aria-pressed": _pressed, ...aria } = attributes;
	// The "Mover" menu is drawn in a portal, but React events still reach the card through it:
	// only what happens inside the card itself may lift it.
	const own = Object.fromEntries(
		Object.entries(listeners ?? {}).map(([name, handler]) => [
			name,
			(event: SyntheticEvent<HTMLElement>) => {
				if (event.currentTarget.contains(event.target as Node))
					(handler as (e: SyntheticEvent) => void)(event);
			},
		]),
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
			// The title link would start the browser's own link drag, which takes the pointer away.
			onDragStart={(event) => event.preventDefault()}
		/>
	);
}
