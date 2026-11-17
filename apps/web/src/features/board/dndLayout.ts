import { vi } from "vitest";
import { DENSITY_METRICS } from "../../app/density";

/** The card size of the density on `<html>`, as `--card-min-h` and `--card-gap` draw it. */
function cardMetrics() {
	const density =
		document.documentElement.dataset.density === "compact"
			? "compact"
			: "comfortable";
	const { cardMinH, cardGap } = DENSITY_METRICS[density];
	return { height: cardMinH, stride: cardMinH + cardGap };
}

/**
 * jsdom has no layout: columns sit 300 px apart, cards one card and one gap apart, each as tall as
 * the density's card (92 px and 8 px comfortable). On a board with lanes each lane is 1000 px below
 * the one before, and its cells (`[data-cell]`) sit 300 px apart.
 */
export function stubLayout() {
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
	const indexIn = (el: Element) =>
		Array.from(el.parentElement?.children ?? []).indexOf(el);
	const layout = (el: Element): DOMRect => {
		// The copy that follows the pointer is as big as, and starts where, the card it copies.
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
		const cell = el.closest("[data-cell]");
		if (cell) {
			const lanes = Array.from(document.querySelectorAll("[data-lane]"));
			const lane = cell.closest("[data-lane]");
			const top = (lane ? lanes.indexOf(lane) : 0) * 1000;
			const left = indexIn(cell) * 300;
			if (el === cell) return rect(left, top, 288, 900);
			const card = el.closest("li[data-task-id]");
			if (card && card === el) {
				const cards = Array.from(
					cell.querySelectorAll("li[data-task-id]"),
				).filter((c) => !c.closest("[data-overlay]"));
				const { height, stride } = cardMetrics();
				return rect(
					left + 8,
					top + 40 + cards.indexOf(card) * stride,
					272,
					height,
				);
			}
			return rect(left + 8, top + 40, 272, 800);
		}
		const section = el.closest("section[id^='column-']");
		if (!section) return rect(0, 0, 0, 0);
		const left = indexIn(section) * 300;
		if (el === section) return rect(left, 0, 288, 800);
		const card = el.closest("li[data-task-id]");
		if (card && card === el) {
			const cards = Array.from(
				section.querySelectorAll("li[data-task-id]"),
			).filter((c) => !c.closest("[data-overlay]"));
			const { height, stride } = cardMetrics();
			return rect(left + 8, 40 + cards.indexOf(card) * stride, 272, height);
		}
		return rect(left + 8, 40, 272, 700);
	};
	return vi
		.spyOn(Element.prototype, "getBoundingClientRect")
		.mockImplementation(function (this: Element) {
			return layout(this);
		});
}
