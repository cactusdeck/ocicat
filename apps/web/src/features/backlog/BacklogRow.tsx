import type { CycleDTO, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type DragEvent, memo, type SyntheticEvent, useMemo } from "react";
import { useT } from "../../i18n";
import { Button, Menu, type MenuItem } from "../../ui";
import { MoveIcon } from "../../ui/icons";
import { ariaKeys } from "../../ui/shortcutKeys";
import { cycleLabel } from "../cycles/cycleModel";
import { keysOf } from "../palette/shortcuts";
import { type TaskLookups, TaskRow } from "../tasks/TaskRow";
import styles from "./Backlog.module.css";

/** The "Mover a ciclo" menu of a row: one item per cycle the task can go to. */
function CycleMenu({
	task,
	cycles,
	onPick,
}: {
	task: TaskSummaryDTO;
	cycles: readonly CycleDTO[];
	onPick(cycle: CycleDTO): void;
}) {
	const t = useT();
	const items: MenuItem[] = [
		{ heading: t("backlog.move.heading"), shortcut: keysOf("move") },
		...cycles.map(
			(cycle): MenuItem => ({
				id: cycle.id,
				label: cycleLabel(cycle, t),
				onSelect: () => onPick(cycle),
			}),
		),
	];
	return (
		<Menu
			align="end"
			trigger={
				<Button
					variant="ghost"
					size="sm"
					className={styles.moveButton}
					data-move-trigger=""
					aria-keyshortcuts={ariaKeys(keysOf("move"))}
					aria-label={t("backlog.move.label", { ref: task.ref })}
				>
					<MoveIcon />
				</Button>
			}
			items={items}
		/>
	);
}

/**
 * One task of the backlog. Whoever can move tasks can drag it (the row takes the focus, Space lifts
 * it) and send it to a cycle from its menu; for anyone else it is a plain row.
 *
 * A lift or a drop redraws every drawn row (dnd-kit tells each its place; a long backlog draws only
 * the rows near the screen), so a row only redraws when its own props change, and the row's content
 * (`TaskRow`'s) only when the task, the lookups or the menu do: give it stable `lookups`, `cycles`
 * and `onCycle`.
 */
export const BacklogRow = memo(function BacklogRow({
	task,
	lookups,
	cycles,
	canMove,
	pending,
	onCycle,
	position,
	size,
}: {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	cycles: readonly CycleDTO[];
	canMove: boolean;
	pending: boolean;
	onCycle(task: TaskSummaryDTO, cycle: CycleDTO): void;
	/** Place in the whole list and its length, when rows are left out of the drawing. */
	position?: number;
	size?: number;
}) {
	const place = { "aria-posinset": position, "aria-setsize": size };
	if (!canMove) return <TaskRow task={task} lookups={lookups} {...place} />;
	return (
		<SortableRow
			place={place}
			task={task}
			lookups={lookups}
			cycles={cycles}
			pending={pending}
			onCycle={onCycle}
		/>
	);
});

/** Only reacts to events that start inside the row: the menu is in a portal, but React events still reach the row through it. */
function ownListeners(listeners: Record<string, unknown> | undefined) {
	return Object.fromEntries(
		Object.entries(listeners ?? {}).map(([name, handler]) => [
			name,
			(event: SyntheticEvent<HTMLElement>) => {
				if (event.currentTarget.contains(event.target as Node))
					(handler as (e: SyntheticEvent) => void)(event);
			},
		]),
	);
}

/** The title link would start the browser's own link drag, which takes the pointer away. */
const noLinkDrag = (event: DragEvent<HTMLElement>) => event.preventDefault();

function SortableRow({
	place,
	task,
	lookups,
	cycles,
	pending,
	onCycle,
}: {
	place: { "aria-posinset"?: number; "aria-setsize"?: number };
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	cycles: readonly CycleDTO[];
	pending: boolean;
	onCycle(task: TaskSummaryDTO, cycle: CycleDTO): void;
}) {
	const t = useT();
	const { attributes, listeners, setNodeRef, transform, isDragging } =
		useSortable({
			id: task.id,
			data: { type: "row" },
			// A row whose move is on its way cannot be lifted again, but others can land next to it.
			disabled: { draggable: pending, droppable: false },
			attributes: { roleDescription: t("backlog.dnd.role") },
			animateLayoutChanges: () => false,
			transition: null,
		});
	// The row is a list item with a hint, not a button inside the list.
	const { role: _role, "aria-pressed": _pressed, ...aria } = attributes;
	// Only what happens inside the row itself may lift it (the same listeners for as long as they last).
	const own = useMemo(() => ownListeners(listeners), [listeners]);
	// The same menu element while nothing it shows changes, so the row's content is not redrawn.
	const menu = useMemo(
		() =>
			cycles.length > 0 ? (
				<CycleMenu
					task={task}
					cycles={cycles}
					onPick={(cycle) => onCycle(task, cycle)}
				/>
			) : null,
		[task, cycles, onCycle],
	);
	return (
		<TaskRow
			task={task}
			lookups={lookups}
			ref={setNodeRef}
			{...aria}
			{...place}
			{...own}
			style={{ transform: CSS.Translate.toString(transform) }}
			data-dragging={isDragging || undefined}
			data-pending={pending || undefined}
			onDragStart={noLinkDrag}
			menu={menu}
		/>
	);
}
