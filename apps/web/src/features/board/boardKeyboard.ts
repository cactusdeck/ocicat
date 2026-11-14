import type { KeyboardCoordinateGetter } from "@dnd-kit/core";
import type { DropTarget } from "./dropTarget";

interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** A column as the keyboard sees it: where it is and where its cards are, top to bottom. */
export interface KeyboardColumn {
	statusId: string;
	box: Box;
	cards: { id: string; box: Box }[];
}

/** A place the dragged card can be dropped, and the point that puts it there. */
export interface Slot extends DropTarget {
	x: number;
	y: number;
}

const centerOf = (b: Box) => ({
	x: b.left + b.width / 2,
	y: b.top + b.height / 2,
});

/**
 * The places a card can land in each column, in order: before each other card and after the last
 * one. Each is a point inside the card it is next to (the upper or lower quarter), so the same
 * collision as the mouse's resolves it; the dragged card's own place is its own centre. A column
 * with no cards on screen has one place, its middle.
 */
export function boardSlots(
	columns: readonly KeyboardColumn[],
	activeId: string,
): Slot[][] {
	return columns.map((column) => {
		const own = column.cards.findIndex((c) => c.id === activeId);
		const others = column.cards.filter((c) => c.id !== activeId);
		if (others.length === 0 && own === -1) {
			const { x } = centerOf(column.box);
			return [
				{
					toStatusId: column.statusId,
					afterTaskId: null,
					x,
					y: column.box.top + Math.min(60, column.box.height / 2),
				},
			];
		}
		const slots: Slot[] = [];
		if (others.length === 0) {
			// Alone in its column: the only place is where it is.
			const ownBox = column.cards[own]?.box;
			return ownBox
				? [
						{
							toStatusId: column.statusId,
							afterTaskId: null,
							...centerOf(ownBox),
						},
					]
				: slots;
		}
		for (let k = 0; k <= others.length; k++) {
			const before = others[k];
			const after = others[k - 1];
			const box = (before ?? after)?.box;
			if (!box) continue;
			const x = centerOf(box).x;
			slots.push({
				toStatusId: column.statusId,
				afterTaskId: after?.id ?? null,
				x,
				y: before ? box.top + box.height * 0.25 : box.top + box.height * 0.75,
			});
		}
		if (own !== -1) {
			// Where it is now sits between its neighbours: that slot is the card's own centre.
			const ownBox = column.cards[own]?.box;
			const predecessor = column.cards[own - 1]?.id ?? null;
			const slot = slots.find((s) => s.afterTaskId === predecessor);
			if (slot && ownBox) {
				slot.x = centerOf(ownBox).x;
				slot.y = centerOf(ownBox).y;
			}
		}
		return slots;
	});
}

/**
 * Where an arrow key takes the dragged card from `from` (its centre): Up and Down walk the places
 * of its column; Left and Right go to the neighbouring column, to the same place counted from the
 * top. Null when there is nowhere to go (or the key is not an arrow).
 */
export function nextSlot(
	slots: readonly (readonly Slot[])[],
	from: { x: number; y: number },
	code: string,
): Slot | null {
	let col = -1;
	let best = Number.POSITIVE_INFINITY;
	slots.forEach((list, c) => {
		const x = list[0]?.x;
		if (x === undefined) return;
		const d = Math.abs(x - from.x);
		if (d < best) {
			best = d;
			col = c;
		}
	});
	const list = slots[col];
	if (!list) return null;
	let row = 0;
	best = Number.POSITIVE_INFINITY;
	list.forEach((slot, r) => {
		const d = Math.abs(slot.y - from.y);
		if (d < best) {
			best = d;
			row = r;
		}
	});
	if (code === "ArrowDown") return list[row + 1] ?? null;
	if (code === "ArrowUp") return list[row - 1] ?? null;
	const step = code === "ArrowRight" ? 1 : code === "ArrowLeft" ? -1 : 0;
	if (step === 0) return null;
	// A neighbour with nothing to land on (it cannot happen, every column has a place) is skipped.
	for (let c = col + step; c >= 0 && c < slots.length; c += step) {
		const next = slots[c];
		if (next?.length) return next[Math.min(row, next.length - 1)] ?? null;
	}
	return null;
}

/** The keyboard's way around the board for dnd-kit: a place per press, not a step of pixels. */
export const boardKeyboardCoordinates: KeyboardCoordinateGetter = (
	event,
	{ context: { active, collisionRect, droppableContainers, droppableRects } },
) => {
	if (!active || !collisionRect) return undefined;
	const columns = new Map<string, KeyboardColumn>();
	const cards: { statusId: string; id: string; box: Box }[] = [];
	for (const container of droppableContainers.getEnabled()) {
		const rect = droppableRects.get(container.id);
		const data = container.data.current as
			| { type?: string; statusId?: string }
			| undefined;
		if (!rect || !data?.statusId) continue;
		if (data.type === "column")
			columns.set(data.statusId, {
				statusId: data.statusId,
				box: rect,
				cards: [],
			});
		else if (data.type === "card")
			cards.push({
				statusId: data.statusId,
				id: String(container.id),
				box: rect,
			});
	}
	for (const card of cards.sort((a, b) => a.box.top - b.box.top))
		columns.get(card.statusId)?.cards.push({ id: card.id, box: card.box });
	const ordered = [...columns.values()].sort((a, b) => a.box.left - b.box.left);
	const here = centerOf(collisionRect);
	const slot = nextSlot(
		boardSlots(ordered, String(active.id)),
		here,
		event.code,
	);
	if (!slot) return undefined;
	// dnd-kit moves the card's top-left corner, so the point is turned back into one.
	return {
		x: slot.x - collisionRect.width / 2,
		y: slot.y - collisionRect.height / 2,
	};
};
