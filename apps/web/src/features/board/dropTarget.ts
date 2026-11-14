/** The tasks a column has on screen, in order. */
export interface DropColumn {
	statusId: string;
	taskIds: readonly string[];
}

/** Which half of the card the dragged one is over. */
export type DropPosition = "top" | "bottom";

/** Where a drop would land: in this status, right after that card (null = at the top). */
export interface DropTarget {
	toStatusId: string;
	afterTaskId: string | null;
}

const COLUMN_PREFIX = "column:";

/** The droppable id of a whole column (used when there is no card to point at). */
export const columnDropId = (statusId: string): string =>
	`${COLUMN_PREFIX}${statusId}`;

/**
 * Where dropping on `overId` puts the dragged card: on a card's upper half it goes before it, on
 * the lower half after it; on a column (empty or folded) it goes on top. The dragged card itself
 * is left out of the neighbours, so dropping on your own place gives your own place. Null when
 * `overId` is nothing the board knows.
 */
export function dropTarget(
	columns: readonly DropColumn[],
	overId: string,
	position: DropPosition,
	activeId?: string,
): DropTarget | null {
	if (overId.startsWith(COLUMN_PREFIX)) {
		const statusId = overId.slice(COLUMN_PREFIX.length);
		return columns.some((c) => c.statusId === statusId)
			? { toStatusId: statusId, afterTaskId: null }
			: null;
	}
	const column = columns.find((c) => c.taskIds.includes(overId));
	if (!column) return null;
	const others = column.taskIds.filter((id) => id !== activeId);
	if (overId === activeId) {
		// Over itself: the place it already has.
		const at = column.taskIds.indexOf(overId);
		return {
			toStatusId: column.statusId,
			afterTaskId: at > 0 ? (column.taskIds[at - 1] ?? null) : null,
		};
	}
	const at = others.indexOf(overId);
	const afterTaskId =
		position === "top" ? (at > 0 ? (others[at - 1] ?? null) : null) : overId;
	return { toStatusId: column.statusId, afterTaskId };
}

/** True when dropping at `target` leaves `activeId` where it is. */
export function isSamePlace(
	columns: readonly DropColumn[],
	activeId: string,
	target: DropTarget,
): boolean {
	const column = columns.find((c) => c.taskIds.includes(activeId));
	if (!column || column.statusId !== target.toStatusId) return false;
	const at = column.taskIds.indexOf(activeId);
	return target.afterTaskId === (at > 0 ? column.taskIds[at - 1] : null);
}
