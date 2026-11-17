import type { KeyboardCoordinateGetter } from "@dnd-kit/core";
import type { DropTarget } from "./dropTarget";

interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * A column as the keyboard sees it: where it is and where its cards are, top to bottom. On a board
 * with lanes it is one cell, and `laneKey` says which lane.
 */
export interface KeyboardColumn {
	statusId: string;
	laneKey?: string | null;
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
 * The places a card can land in each column (or cell), in order: before each other card and after the last
 * one. Each is a point inside the card it is next to (the upper or lower quarter), so the same
 * collision as the mouse's resolves it; the dragged card's own place is its own centre. A column
 * with no cards on screen has one place, its middle.
 */
export function boardSlots(
	columns: readonly KeyboardColumn[],
	activeId: string,
): Slot[][] {
	return columns.map((column) =>
		column.laneKey === undefined
			? columnSlots(column, activeId)
			: columnSlots(column, activeId).map((slot) => ({
					...slot,
					toLaneKey: column.laneKey,
				})),
	);
}

function columnSlots(column: KeyboardColumn, activeId: string): Slot[] {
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
}

/** The columns of each lane, in order (a board without lanes is one lane). */
function lanesOf(slots: readonly (readonly Slot[])[]): (readonly Slot[])[][] {
	const lanes: (readonly Slot[])[][] = [];
	let last: string | null | undefined;
	for (const list of slots) {
		const first = list[0];
		if (!first) continue;
		const lane = lanes[lanes.length - 1];
		if (lane && first.toLaneKey === last) lane.push(list);
		else lanes.push([list]);
		last = first.toLaneKey;
	}
	return lanes;
}

/** How far `y` is from the places of a lane (0 when it is between its highest and lowest). */
function distanceTo(lane: readonly (readonly Slot[])[], y: number): number {
	const ys = lane.flatMap((list) => list.map((slot) => slot.y));
	return Math.max(Math.min(...ys) - y, y - Math.max(...ys), 0);
}

/**
 * Where an arrow key takes the dragged card from `from` (its centre): Up and Down walk the places
 * of its column and, past its ends, go on to the same column of the lane above or below; Left and
 * Right go to the neighbouring column of the same lane, to the same place counted from the top. Null
 * when there is nowhere to go (or the key is not an arrow).
 */
export function nextSlot(
	slots: readonly (readonly Slot[])[],
	from: { x: number; y: number },
	code: string,
): Slot | null {
	const lanes = lanesOf(slots);
	let laneAt = -1;
	let best = Number.POSITIVE_INFINITY;
	lanes.forEach((lane, l) => {
		const d = distanceTo(lane, from.y);
		if (d < best) {
			best = d;
			laneAt = l;
		}
	});
	const lane = lanes[laneAt];
	if (!lane) return null;
	let col = -1;
	best = Number.POSITIVE_INFINITY;
	lane.forEach((list, c) => {
		const x = list[0]?.x;
		if (x === undefined) return;
		const d = Math.abs(x - from.x);
		if (d < best) {
			best = d;
			col = c;
		}
	});
	const list = lane[col];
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
	const statusId = list[0]?.toStatusId;
	/** The same column in the next lane up or down that has it. */
	const across = (step: 1 | -1) => {
		for (let l = laneAt + step; l >= 0 && l < lanes.length; l += step) {
			const next = lanes[l]?.find((c) => c[0]?.toStatusId === statusId);
			if (next?.length) return next;
		}
		return null;
	};
	if (code === "ArrowDown") return list[row + 1] ?? across(1)?.[0] ?? null;
	if (code === "ArrowUp") {
		if (row > 0) return list[row - 1] ?? null;
		const above = across(-1);
		return above?.[above.length - 1] ?? null;
	}
	const step = code === "ArrowRight" ? 1 : code === "ArrowLeft" ? -1 : 0;
	if (step === 0) return null;
	// A neighbour with nothing to land on (it cannot happen, every column has a place) is skipped.
	for (let c = col + step; c >= 0 && c < lane.length; c += step) {
		const next = lane[c];
		if (next?.length) return next[Math.min(row, next.length - 1)] ?? null;
	}
	return null;
}

/** One key per cell: the status alone without lanes, the lane and the status with them. */
const cellKey = (statusId: string, laneKey: string | null | undefined) =>
	laneKey === undefined ? statusId : JSON.stringify([laneKey, statusId]);

/** The keyboard's way around the board for dnd-kit: a place per press, not a step of pixels. */
export const boardKeyboardCoordinates: KeyboardCoordinateGetter = (
	event,
	{ context: { active, collisionRect, droppableContainers, droppableRects } },
) => {
	if (!active || !collisionRect) return undefined;
	const columns = new Map<string, KeyboardColumn>();
	const cards: { cell: string; id: string; box: Box }[] = [];
	for (const container of droppableContainers.getEnabled()) {
		const rect = droppableRects.get(container.id);
		const data = container.data.current as
			| { type?: string; statusId?: string; laneKey?: string | null }
			| undefined;
		if (!rect || !data?.statusId) continue;
		const cell = cellKey(data.statusId, data.laneKey);
		if (data.type === "column")
			columns.set(cell, {
				statusId: data.statusId,
				...(data.laneKey === undefined ? {} : { laneKey: data.laneKey }),
				box: rect,
				cards: [],
			});
		else if (data.type === "card")
			cards.push({ cell, id: String(container.id), box: rect });
	}
	for (const card of cards.sort((a, b) => a.box.top - b.box.top))
		columns.get(card.cell)?.cards.push({ id: card.id, box: card.box });
	// Lanes top to bottom (the cells of a lane share their top), columns left to right.
	const ordered = [...columns.values()].sort(
		(a, b) => a.box.top - b.box.top || a.box.left - b.box.left,
	);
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
