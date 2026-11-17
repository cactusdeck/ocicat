/**
 * The tasks a column has on screen, in order. On a board with lanes it is one cell: the column of
 * one lane (`laneKey`, null for the lane without a value); without lanes `laneKey` is left out.
 */
export interface DropColumn {
	statusId: string;
	laneKey?: string | null;
	taskIds: readonly string[];
}

/** Which half of the card the dragged one is over. */
export type DropPosition = "top" | "bottom";

/**
 * Where a drop would land: in this status (and, on a board with lanes, this lane), right after
 * that card (null = at the top).
 */
export interface DropTarget {
	toStatusId: string;
	/** Only on a board with lanes. */
	toLaneKey?: string | null;
	afterTaskId: string | null;
}

const COLUMN_PREFIX = "column:";

/**
 * The droppable id of a whole column, or of one cell when `laneKey` is given (used when there is
 * no card to point at).
 */
export const columnDropId = (
	statusId: string,
	laneKey?: string | null,
): string =>
	laneKey === undefined
		? `${COLUMN_PREFIX}${statusId}`
		: `${COLUMN_PREFIX}${JSON.stringify([laneKey, statusId])}`;

/** The same column of the same lane (both without lanes, or both in one lane). */
export const sameCell = (
	a: { statusId: string; laneKey?: string | null },
	b: { statusId: string; laneKey?: string | null },
): boolean => a.statusId === b.statusId && a.laneKey === b.laneKey;

const targetIn = (
	column: DropColumn,
	afterTaskId: string | null,
): DropTarget =>
	column.laneKey === undefined
		? { toStatusId: column.statusId, afterTaskId }
		: {
				toStatusId: column.statusId,
				toLaneKey: column.laneKey,
				afterTaskId,
			};

/**
 * Where dropping on `overId` puts the dragged card: on a card's upper half it goes before it, on
 * the lower half after it; on a column or cell (empty or folded) it goes on top. The dragged card
 * itself is left out of the neighbours, so dropping on your own place gives your own place. Null
 * when `overId` is nothing the board knows.
 */
export function dropTarget(
	columns: readonly DropColumn[],
	overId: string,
	position: DropPosition,
	activeId?: string,
): DropTarget | null {
	if (overId.startsWith(COLUMN_PREFIX)) {
		const column = columns.find(
			(c) => columnDropId(c.statusId, c.laneKey) === overId,
		);
		return column ? targetIn(column, null) : null;
	}
	const column = columns.find((c) => c.taskIds.includes(overId));
	if (!column) return null;
	const others = column.taskIds.filter((id) => id !== activeId);
	if (overId === activeId) {
		// Over itself: the place it already has.
		const at = column.taskIds.indexOf(overId);
		return targetIn(column, at > 0 ? (column.taskIds[at - 1] ?? null) : null);
	}
	const at = others.indexOf(overId);
	const afterTaskId =
		position === "top" ? (at > 0 ? (others[at - 1] ?? null) : null) : overId;
	return targetIn(column, afterTaskId);
}

/** True when dropping at `target` leaves `activeId` where it is. */
export function isSamePlace(
	columns: readonly DropColumn[],
	activeId: string,
	target: DropTarget,
): boolean {
	const column = columns.find((c) => c.taskIds.includes(activeId));
	if (
		!column ||
		!sameCell(column, {
			statusId: target.toStatusId,
			laneKey: target.toLaneKey,
		})
	)
		return false;
	const at = column.taskIds.indexOf(activeId);
	return target.afterTaskId === (at > 0 ? column.taskIds[at - 1] : null);
}
