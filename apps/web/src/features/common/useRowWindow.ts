import { type RefObject, useLayoutEffect, useState } from "react";

/** Lists up to this many rows draw every row; longer ones only the rows near the screen. */
export const WINDOW_FROM = 200;
/** Rows drawn beyond each edge of the screen (about 800 px), so a fast scroll or a key finds them there. */
const OVERSCAN = 20;
/** The drawn range moves in steps of this many rows: scrolling a row or two redraws nothing. */
const STEP = 10;
/** How far apart rows sit (a 40 px row, its line included) until two are measured. */
const STRIDE = 40;

export interface RowWindow {
	/** First row drawn. */
	start: number;
	/** First row after the drawn ones. */
	end: number;
	/**
	 * Room (px) of the rows not drawn above and below, and below that of the rows still to come: the
	 * list's padding, so its height never changes.
	 */
	before: number;
	after: number;
	/** How far apart rows sit (px), measured, or 40 until two rows are. */
	stride: number;
}

/**
 * Which rows of a long list (`count` rows of the same height, the list `list` in a page that scrolls)
 * to draw (all of them while their heights differ): those on screen and some ahead, in steps. `keep` (a row being dragged) is always drawn,
 * with every row between it and the screen, so the range stays one piece. Rows sit `before` px
 * below the list's top, and the visible ones never move when the range changes. Plain rows of a list
 * drawn this way cost nothing to a drag: there are only some sixty of them. `coming` rows that are
 * not loaded yet keep their room below the last one (at the same height), so a page that comes
 * in fills room that is already there and nothing below it moves.
 */
export function useRowWindow(
	list: RefObject<HTMLElement | null>,
	count: number,
	keep: number | null,
	coming = 0,
): RowWindow {
	const [stride, setStride] = useState(STRIDE);
	const [uneven, setUneven] = useState(false);
	const on = count > WINDOW_FROM && !uneven;
	// Null until the screen has been looked at: then every row is drawn, as before the list grew long.
	const [span, setSpan] = useState<{ start: number; end: number } | null>(null);

	// Measures how far apart the drawn rows sit, with every row drawn too, so the first range is right.
	// Rows of different heights (a row that wraps on a narrow screen) cannot be windowed: the room
	// of the rows not drawn would be a guess and the list would jump, so then every row is drawn.
	// Nothing is measured while a row is being dragged: its transform, and those of the rows
	// between its origin and its target, move rows from their places; the last verdict stands.
	useLayoutEffect(() => {
		const rows = list.current?.children;
		if (!rows || keep !== null) return;
		let min = Number.POSITIVE_INFINITY;
		let max = 0;
		let previous: number | undefined;
		for (let i = 1; i < rows.length; i++) {
			const top = (rows[i] as HTMLElement).getBoundingClientRect().top;
			if (previous !== undefined) {
				const gap = top - previous;
				if (gap > 0) {
					min = Math.min(min, gap);
					max = Math.max(max, gap);
				}
			}
			previous = top;
		}
		if (max === 0) return;
		const varies = max - min > 1;
		setUneven((prev) => (prev === varies ? prev : varies));
		if (!varies && Math.abs(min - stride) > 0.5) setStride(min);
	});

	useLayoutEffect(() => {
		if (!on) {
			setSpan((prev) => (prev === null ? prev : null));
			return;
		}
		let frame = 0;
		const update = () => {
			frame = 0;
			const el = list.current;
			if (!el) return;
			const top = -el.getBoundingClientRect().top;
			const screen = window.innerHeight;
			const first = Math.floor(Math.max(0, top) / stride) - OVERSCAN;
			const last = Math.ceil(Math.max(0, top + screen) / stride) + OVERSCAN;
			const start = Math.max(0, Math.floor(first / STEP) * STEP);
			const end = Math.max(start, Math.ceil(last / STEP) * STEP);
			setSpan((prev) =>
				prev?.start === start && prev.end === end ? prev : { start, end },
			);
		};
		const soon = () => {
			if (frame === 0) frame = requestAnimationFrame(update);
		};
		update();
		// Any scroll counts: the page's or that of a box the list is in.
		document.addEventListener("scroll", soon, { capture: true, passive: true });
		window.addEventListener("resize", soon);
		return () => {
			if (frame !== 0) cancelAnimationFrame(frame);
			document.removeEventListener("scroll", soon, { capture: true });
			window.removeEventListener("resize", soon);
		};
	}, [on, list, stride]);

	const reserved = Math.max(0, coming) * stride;
	if (!on || span === null)
		return { start: 0, end: count, before: 0, after: reserved, stride };
	let start = Math.min(span.start, count);
	let end = Math.min(span.end, count);
	if (keep !== null && keep >= 0 && keep < count) {
		start = Math.min(start, keep);
		end = Math.max(end, keep + 1);
	}
	return {
		start,
		end,
		before: start * stride,
		after: (count - end) * stride + reserved,
		stride,
	};
}
