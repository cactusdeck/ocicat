import { vi } from "vitest";

/**
 * jsdom has no layout: the backlog's rows sit 50 px apart (44 px tall) in a column 600 px wide, and
 * the cycles of the side panel are 100 px apart (90 px tall) to its right.
 */
export function stubBacklogLayout() {
	const rect = (left: number, top: number, width: number, height: number) =>
		({
			left,
			top,
			width,
			height,
			right: left + width,
			bottom: top + height,
			x: left,
			y: top,
			toJSON: () => ({}),
		}) as DOMRect;
	const layout = (el: Element): DOMRect => {
		// The copy that follows the pointer is as big as, and starts where, the row it copies.
		const copy =
			el.closest("[data-overlay]") ?? el.querySelector("[data-overlay]");
		if (copy) {
			const id =
				copy.getAttribute("data-overlay") ||
				copy.querySelector("[data-overlay]")?.getAttribute("data-overlay");
			const original = document.querySelector(
				`li[data-task-id="${id}"]:not([data-overlay])`,
			);
			return original ? layout(original) : rect(0, 0, 0, 0);
		}
		const cycle = el.closest("li[data-cycle-id]");
		if (cycle) {
			const all = Array.from(document.querySelectorAll("li[data-cycle-id]"));
			return rect(700, 40 + all.indexOf(cycle) * 100, 280, 90);
		}
		const row = el.closest("li[data-task-id]");
		if (row && row === el) {
			const rows = Array.from(
				document.querySelectorAll("li[data-task-id]"),
			).filter((r) => !r.closest("[data-overlay]"));
			return rect(0, 40 + rows.indexOf(row) * 50, 600, 44);
		}
		return rect(0, 0, 0, 0);
	};
	return vi
		.spyOn(Element.prototype, "getBoundingClientRect")
		.mockImplementation(function (this: Element) {
			return layout(this);
		});
}
