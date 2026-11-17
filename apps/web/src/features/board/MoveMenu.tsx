import type {
	StatusDTO,
	TaskSort,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { useT } from "../../i18n";
import { Button, Menu, type MenuItem, type MenuSelectContext } from "../../ui";
import { MoveIcon } from "../../ui/icons";
import { ariaKeys } from "../../ui/shortcutKeys";
import { keysOf } from "../palette/shortcuts";
import styles from "./Board.module.css";
import { type BoardMover, isManualOrder } from "./moveCache";

/** What a card or row needs to offer "Mover" (see `moveControl`). */
export interface MoveControl {
	/** The columns: statuses, or on the workspace's board the categories. */
	statuses: readonly StatusDTO[];
	/** The column the task is in. */
	current: string;
	/** With the manual order the menu also asks where in the column; otherwise only which status. */
	manual: boolean;
	/**
	 * False on the workspace's board: a place ("Al principio", "Al final") is chosen only in the
	 * task's own column; another column is just its name.
	 */
	placeAcross: boolean;
	/** The task's last move has not been answered yet. */
	pending: boolean;
	onMove(toStatusId: string, atEnd: boolean): void;
	/** On a board with lanes: opens the choice of another lane ("Mover a carril…"). */
	onLane?: (context: MenuSelectContext) => void;
}

/** The control for one task, or undefined where the person cannot move tasks. */
export function moveControl(
	mover: BoardMover,
	statuses: readonly StatusDTO[],
	sort: TaskSort,
	task: TaskSummaryDTO,
	/** On a board with lanes: what "Mover a carril…" opens for this task. */
	onLane?: (context: MenuSelectContext) => void,
): MoveControl | undefined {
	if (!mover.canMove || !mover.movable(task)) return undefined;
	return {
		statuses,
		current: mover.columnOf(task),
		manual: isManualOrder(sort),
		placeAcross: mover.placeAcross,
		pending: mover.pendingIds.has(task.id),
		onMove: (toStatusId, atEnd) =>
			mover.move(task, toStatusId, null, atEnd ? { atEnd } : undefined),
		...(onLane ? { onLane } : {}),
	};
}

/**
 * The "Mover" button of a card or row: a menu with each status and, in manual order, "Al principio"
 * and "Al final" of each; on a board with lanes, "Mover a carril…" too. Everything dragging does can
 * be done from here with the keyboard.
 */
export function MoveMenu({
	task,
	move,
}: {
	task: TaskSummaryDTO;
	move: MoveControl;
}) {
	const t = useT();
	const items: MenuItem[] = [
		{ heading: t("board.move.heading"), shortcut: keysOf("move") },
		...move.statuses.flatMap((status): MenuItem[] => {
			const own = status.id === move.current;
			if (!move.manual || (!move.placeAcross && !own)) {
				// Without the manual order there is no place to choose, and no sense in "moving" to where it is.
				return own
					? []
					: [
							{
								id: `${status.id}`,
								label: status.name,
								onSelect: () => move.onMove(status.id, false),
							},
						];
			}
			return [
				{
					id: `${status.id}-start`,
					label: t("board.move.start", { status: status.name }),
					onSelect: () => move.onMove(status.id, false),
				},
				{
					id: `${status.id}-end`,
					label: t("board.move.end", { status: status.name }),
					onSelect: () => move.onMove(status.id, true),
				},
			];
		}),
		...(move.onLane
			? [
					{ separator: true as const },
					{
						id: "lane",
						label: t("board.move.toLane"),
						onSelect: move.onLane,
					},
				]
			: []),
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
					aria-label={t("board.move.label", { ref: task.ref })}
				>
					<MoveIcon />
				</Button>
			}
			items={items}
		/>
	);
}
