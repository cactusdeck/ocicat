import type { CycleDTO, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	type Active,
	type Announcements,
	type CollisionDetection,
	closestCenter,
	DndContext,
	type DragEndEvent,
	type DragStartEvent,
	type DroppableContainer,
	type KeyboardCoordinateGetter,
	KeyboardSensor,
	MouseSensor,
	type Over,
	pointerWithin,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	SortableContext,
	sortableKeyboardCoordinates,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { MOUSE_DISTANCE, TOUCH_DELAY } from "../board/BoardDnd";
import { cycleLabel } from "../cycles/cycleModel";
import type { BacklogActions } from "./useBacklogActions";

/** Droppable ids of the cycles in the side panel; rows use their task id. */
export const CYCLE_PREFIX = "cycle:";
export const cycleDropId = (cycleId: string) => `${CYCLE_PREFIX}${cycleId}`;
const isCycle = (id: unknown) => String(id).startsWith(CYCLE_PREFIX);

/**
 * Over a cycle of the panel while the pointer is inside it; otherwise the row whose centre the
 * dragged one is nearest to. With the keyboard (no pointer) the nearest of all of them.
 */
export const backlogCollisions: CollisionDetection = (args) => {
	if (args.pointerCoordinates) {
		const inCycle = pointerWithin(args).filter((c) => isCycle(c.id));
		if (inCycle.length > 0) return inCycle;
		return closestCenter({
			...args,
			droppableContainers: args.droppableContainers.filter(
				(c) => !isCycle(c.id),
			),
		});
	}
	return closestCenter(args);
};

/**
 * Up and Down walk the rows (or the cycles, once over one); Right goes to the panel and Left back to
 * the rows. dnd-kit's own getter does the walking; this only says which places each key may reach.
 */
export const backlogKeyboardCoordinates: KeyboardCoordinateGetter = (
	event,
	args,
) => {
	const onCycle = isCycle(args.context.over?.id ?? "");
	const vertical = event.code === "ArrowUp" || event.code === "ArrowDown";
	const reach = (container: DroppableContainer) => {
		if (vertical)
			return onCycle ? isCycle(container.id) : !isCycle(container.id);
		return event.code === "ArrowRight"
			? isCycle(container.id)
			: !isCycle(container.id);
	};
	const all = args.context.droppableContainers;
	const only = {
		get: (id: string | number) => all.get(id),
		getEnabled: () => all.getEnabled().filter(reach),
	} as typeof all;
	return sortableKeyboardCoordinates(event, {
		...args,
		context: { ...args.context, droppableContainers: only },
	});
};

function useSensorsFor() {
	return useSensors(
		useSensor(MouseSensor, {
			activationConstraint: { distance: MOUSE_DISTANCE },
		}),
		useSensor(TouchSensor, {
			activationConstraint: { delay: TOUCH_DELAY, tolerance: 5 },
		}),
		useSensor(KeyboardSensor, {
			keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
			coordinateGetter: backlogKeyboardCoordinates,
		}),
	);
}

/**
 * Drag and drop for the backlog, with the mouse, a finger (after a short press) and the keyboard
 * (Space lifts, Up and Down choose the place, Right goes to the cycles of the panel, Space drops,
 * Escape cancels, each step announced in the live region). Dropping on a row reorders; dropping on
 * a cycle sends the task there.
 */
export function BacklogDnd({
	tasks,
	cycles,
	actions,
	children,
}: {
	tasks: readonly TaskSummaryDTO[];
	cycles: readonly CycleDTO[];
	actions: BacklogActions;
	children: ReactNode;
}) {
	const t = useT();
	const sensors = useSensorsFor();
	const ids = useMemo(() => tasks.map((task) => task.id), [tasks]);
	const [, setActive] = useState<string | null>(null);
	const lastOver = useRef<string | null>(null);
	const release = useRef<(() => void) | null>(null);
	const stopHolding = () => {
		release.current?.();
		release.current = null;
	};

	const names = useMemo(() => {
		const refOf = (id: string | number) =>
			tasks.find((task) => task.id === id)?.ref ?? "";
		const cycleOf = (id: string | number) =>
			cycles.find((c) => cycleDropId(c.id) === id);
		/** The place `over` is: a cycle (by name) or a row (its 1-based position); null elsewhere. */
		const where = (over: Over | null) => {
			if (!over) return null;
			const cycle = cycleOf(over.id);
			if (cycle) return { cycle: cycleLabel(cycle, t) } as const;
			const at = ids.indexOf(String(over.id));
			return at === -1 ? null : ({ position: at + 1 } as const);
		};
		return { refOf, cycleOf, where };
	}, [tasks, cycles, ids, t]);
	const { refOf, cycleOf, where } = names;

	const announcements = useMemo<Announcements>(() => {
		const total = ids.length;
		const over = ({ active, over }: { active: Active; over: Over | null }) => {
			const ref = refOf(active.id);
			const place = where(over);
			const text = !place
				? t("backlog.dnd.outside", { ref })
				: place.cycle !== undefined
					? t("backlog.dnd.overCycle", { ref, name: place.cycle })
					: t("backlog.dnd.over", {
							ref,
							position: place.position ?? 0,
							total,
						});
			if (text === lastOver.current) return undefined;
			lastOver.current = text;
			return text;
		};
		return {
			onDragStart({ active }) {
				const ref = refOf(active.id);
				const position = ids.indexOf(String(active.id)) + 1;
				lastOver.current = t("backlog.dnd.over", { ref, position, total });
				return t("backlog.dnd.pickedUp", { ref, position, total });
			},
			onDragMove: ({ active, over: o }) =>
				o ? over({ active, over: o }) : undefined,
			onDragOver: over,
			onDragEnd({ active, over: o }) {
				const ref = refOf(active.id);
				const place = where(o);
				if (!place) return t("backlog.dnd.outside", { ref });
				return place.cycle !== undefined
					? t("backlog.dnd.droppedCycle", { ref, name: place.cycle })
					: t("backlog.dnd.dropped", {
							ref,
							position: place.position ?? 0,
							total,
						});
			},
			onDragCancel({ active }) {
				return t("backlog.dnd.cancelled", {
					ref: refOf(active.id),
					position: ids.indexOf(String(active.id)) + 1,
					total,
				});
			},
		};
	}, [ids, refOf, where, t]);

	const onDragStart = (event: DragStartEvent) => {
		stopHolding();
		release.current = actions.hold();
		setActive(String(event.active.id));
	};
	const finish = () => {
		setActive(null);
		stopHolding();
	};
	const onDragEnd = (event: DragEndEvent) => {
		const { active, over } = event;
		const task = tasks.find((x) => x.id === active.id);
		const focus =
			event.activatorEvent instanceof KeyboardEvent ? "card" : "none";
		if (task && over) {
			const cycle = cycleOf(over.id);
			if (cycle) actions.toCycle(task, cycle, focus);
			else {
				const to = ids.indexOf(String(over.id));
				if (to !== -1) actions.reorder(task.id, to, focus);
			}
		}
		finish();
	};

	return (
		<DndContext
			sensors={sensors}
			collisionDetection={backlogCollisions}
			onDragStart={onDragStart}
			onDragEnd={onDragEnd}
			onDragCancel={finish}
			accessibility={{
				announcements,
				screenReaderInstructions: { draggable: t("backlog.dnd.instructions") },
			}}
		>
			<SortableContext items={ids} strategy={verticalListSortingStrategy}>
				{children}
			</SortableContext>
		</DndContext>
	);
}
