import type { CycleDTO, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { SyntheticEvent } from "react";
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
 */
export function BacklogRow({
	task,
	lookups,
	cycles,
	canMove,
	pending,
	onCycle,
}: {
	task: TaskSummaryDTO;
	lookups: TaskLookups;
	cycles: readonly CycleDTO[];
	canMove: boolean;
	pending: boolean;
	onCycle(task: TaskSummaryDTO, cycle: CycleDTO): void;
}) {
	if (!canMove) return <TaskRow task={task} lookups={lookups} />;
	return (
		<SortableRow
			task={task}
			lookups={lookups}
			cycles={cycles}
			pending={pending}
			onCycle={onCycle}
		/>
	);
}

function SortableRow({
	task,
	lookups,
	cycles,
	pending,
	onCycle,
}: {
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
	// The menu is drawn in a portal, but React events still reach the row through it: only what
	// happens inside the row itself may lift it.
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
		<TaskRow
			task={task}
			lookups={lookups}
			ref={setNodeRef}
			{...aria}
			{...own}
			style={{ transform: CSS.Translate.toString(transform) }}
			data-dragging={isDragging || undefined}
			data-pending={pending || undefined}
			// The title link would start the browser's own link drag, which takes the pointer away.
			onDragStart={(event) => event.preventDefault()}
			menu={
				cycles.length > 0 ? (
					<CycleMenu
						task={task}
						cycles={cycles}
						onPick={(cycle) => onCycle(task, cycle)}
					/>
				) : null
			}
		/>
	);
}
