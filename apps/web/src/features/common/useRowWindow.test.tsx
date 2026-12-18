import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RowWindow, useRowWindow, WINDOW_FROM } from "./useRowWindow";

/** Where the list starts on screen (negative once scrolled past) and how far apart rows sit. */
const screen: {
	listTop: number;
	stride: number;
	/** When set, the height of each row by index (rows of different heights). */
	heightOf: ((index: number) => number) | null;
	/** A row lifted by a drag sits this far from its place. */
	liftedBy: number;
	/** Rows from here to the lifted one are shifted by this much (dnd-kit's sortable strategy). */
	shiftedBy: number;
} = { listTop: 0, stride: 40, heightOf: null, liftedBy: 0, shiftedBy: 0 };

const topOf = (index: number) => {
	const { heightOf } = screen;
	if (!heightOf) return screen.listTop + index * screen.stride;
	let top = screen.listTop;
	for (let i = 0; i < index; i++) top += heightOf(i);
	return top;
};

function stubLayout() {
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			const index = Number((this as HTMLElement).dataset.index ?? -1);
			const shifted =
				index >= 7 && index < 12 && !(this as HTMLElement).dataset.dragging
					? screen.shiftedBy
					: 0;
			const lifted = (this as HTMLElement).dataset.dragging
				? screen.liftedBy
				: 0;
			const top =
				this.tagName === "UL"
					? screen.listTop
					: topOf(index) + lifted + shifted;
			return {
				top,
				bottom: top + 40,
				left: 0,
				right: 600,
				width: 600,
				height: 40,
				x: 0,
				y: top,
				toJSON: () => ({}),
			} as DOMRect;
		},
	);
	vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
}

function List({
	count,
	keep = null,
	coming = 0,
	seen,
}: {
	count: number;
	keep?: number | null;
	coming?: number;
	seen(w: RowWindow): void;
}) {
	const ref = useRef<HTMLUListElement>(null);
	const w = useRowWindow(ref, count, keep, coming);
	seen(w);
	return (
		<ul
			ref={ref}
			style={{ paddingTop: w.before, paddingBottom: w.after }}
			aria-label="rows"
		>
			{Array.from({ length: w.end - w.start }, (_, i) => w.start + i).map(
				(row) => (
					<li
						key={row}
						data-index={row}
						data-dragging={keep === row ? "" : undefined}
					>
						{row}
					</li>
				),
			)}
		</ul>
	);
}

const scrollTo = async (listTop: number) => {
	screen.listTop = listTop;
	await act(async () => {
		document.dispatchEvent(new Event("scroll"));
		await new Promise((r) => requestAnimationFrame(() => r(null)));
	});
};

afterEach(() => {
	vi.restoreAllMocks();
	screen.listTop = 0;
	screen.stride = 40;
	screen.heightOf = null;
	screen.liftedBy = 0;
	screen.shiftedBy = 0;
});

describe("useRowWindow", () => {
	it("draws every row of a list that is not long", () => {
		stubLayout();
		let last: RowWindow | undefined;
		render(<List count={WINDOW_FROM} seen={(w) => (last = w)} />);
		expect(last).toEqual({
			start: 0,
			end: WINDOW_FROM,
			before: 0,
			after: 0,
			stride: 40,
		});
	});

	it("keeps the room of the rows still to come below the loaded ones, short list or long", async () => {
		stubLayout();
		let last: RowWindow | undefined;
		const { rerender } = render(
			<List count={50} coming={950} seen={(w) => (last = w)} />,
		);
		expect(last).toMatchObject({ start: 0, end: 50, before: 0 });
		expect(last?.after).toBe(950 * 40);
		// Loaded and still to come together always take the room of the thousand.
		rerender(<List count={300} coming={700} seen={(w) => (last = w)} />);
		await scrollTo(-100 * 40);
		const w = last as RowWindow;
		expect(w.end).toBeLessThan(300);
		expect(w.before + (w.end - w.start) * 40 + w.after).toBe(1000 * 40);
	});

	it("draws only the rows near the screen of a long list, and keeps its full height", () => {
		stubLayout();
		let last = { start: -1, end: -1, before: -1, after: -1 };
		const { container } = render(
			<List count={1000} seen={(w) => (last = w)} />,
		);
		// 800 px of screen hold 20 rows; 20 more below are drawn ahead, in steps of 10.
		expect(last.start).toBe(0);
		expect(last.end).toBe(40);
		expect(container.querySelectorAll("li")).toHaveLength(40);
		// The rows not drawn still take their room: the scroll height does not change.
		expect(last.before + (last.end - last.start) * 40 + last.after).toBe(
			1000 * 40,
		);
	});

	it("follows the scroll: rows above and below the screen are dropped, the visible ones stay in place", async () => {
		stubLayout();
		let last = { start: -1, end: -1, before: -1, after: -1 };
		const { container } = render(
			<List count={1000} seen={(w) => (last = w)} />,
		);
		// Row 505 at the top of the screen: 20 rows on screen and 20 more each side, in steps of 10.
		await scrollTo(-505 * 40);
		expect(last.start).toBe(480);
		expect(last.end).toBe(550);
		expect(last.before).toBe(last.start * 40);
		expect(last.after).toBe((1000 - last.end) * 40);
		const first = container.querySelector("li");
		expect(first?.dataset.index).toBe(String(last.start));
		// Scrolling a single row does not redraw the list.
		const before = { ...last };
		await scrollTo(-506 * 40);
		expect(last).toEqual(before);
	});

	it("keeps a row it is told to keep (the one being dragged), even far from the screen", async () => {
		stubLayout();
		let last = { start: -1, end: -1, before: -1, after: -1 };
		const { rerender } = render(
			<List count={1000} keep={3} seen={(w) => (last = w)} />,
		);
		await scrollTo(-500 * 40);
		// From the kept row down to the screen, in one piece.
		expect(last.start).toBe(3);
		expect(last.before).toBe(3 * 40);
		expect(last.end).toBeGreaterThanOrEqual(540);
		rerender(<List count={1000} keep={null} seen={(w) => (last = w)} />);
		expect(last.start).toBeGreaterThanOrEqual(470);
	});

	it("measures how far apart rows sit", async () => {
		screen.stride = 50;
		stubLayout();
		let last = { start: -1, end: -1, before: -1, after: -1 };
		render(<List count={1000} seen={(w) => (last = w)} />);
		await scrollTo(-500 * 50);
		expect(last.before).toBe(last.start * 50);
		expect(last.after).toBe((1000 - last.end) * 50);
		expect(last.start).toBeGreaterThanOrEqual(470);
		expect(last.start).toBeLessThanOrEqual(480);
	});

	it("draws every row, and does not loop, when the rows are not all the same height", async () => {
		// Rows that wrap on a narrow screen: 40 px and 80 px, one after the other.
		screen.heightOf = (index) => (index % 2 === 0 ? 40 : 80);
		stubLayout();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		let last = { start: -1, end: -1, before: -1, after: -1 };
		let renders = 0;
		const { container } = render(
			<List
				count={1000}
				seen={(w) => {
					renders++;
					last = w;
				}}
			/>,
		);
		await scrollTo(-5000);
		expect(last).toEqual({
			start: 0,
			end: 1000,
			before: 0,
			after: 0,
			stride: 40,
		});
		expect(container.querySelectorAll("li")).toHaveLength(1000);
		expect(renders).toBeLessThan(10);
		expect(errors).not.toHaveBeenCalled();
	});

	it("keeps the window when only the row being dragged is out of place", async () => {
		screen.liftedBy = 333;
		stubLayout();
		let last = { start: -1, end: -1, before: -1, after: -1 };
		render(<List count={1000} keep={5} seen={(w) => (last = w)} />);
		await scrollTo(-500 * 40);
		expect(last.before).toBe(last.start * 40);
		expect(last.end).toBeLessThan(1000);
	});

	it("keeps the window during a drag that shifts the rows between its origin and its target", async () => {
		stubLayout();
		let last = { start: -1, end: -1, before: -1, after: -1 };
		const { rerender } = render(
			<List count={1000} keep={null} seen={(w) => (last = w)} />,
		);
		// A row is lifted: dnd-kit moves rows 7..11 by one row height, so one gap becomes twice the stride.
		screen.shiftedBy = 40;
		rerender(<List count={1000} keep={3} seen={(w) => (last = w)} />);
		await scrollTo(0);
		expect(last.end).toBeLessThan(1000);
		expect(last.after).toBe((1000 - last.end) * 40);
	});
});
