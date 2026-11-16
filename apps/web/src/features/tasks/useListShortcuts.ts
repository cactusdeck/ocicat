import type { RefObject } from "react";
import { openControl } from "../palette/openControl";
import { useShortcut } from "../palette/useShortcuts";
import { requestProperty, type TaskProperty } from "./propertyRequest";
import { ROW_LINK } from "./useRowKeys";

const ROW = "li[data-task-id]";
const MOVE_TRIGGER = "[data-move-trigger]";

/** A row or card gets the focus on the element that takes it: a card that can be dragged, the card; otherwise its link. */
function focusRow(row: HTMLElement) {
	(row.tabIndex >= 0 ? row : row.querySelector<HTMLElement>(ROW_LINK))?.focus();
}

/**
 * The shortcuts of a list or a board: `j` and `k` walk the rows (or cards, column after column),
 * `m` opens the "Mover" menu of the focused one and `s a p t l d` open the panel of the focused one
 * on that property. All of them need the focus to be on a row; `container` is where the rows are.
 */
export function useListShortcuts(container: RefObject<HTMLElement | null>) {
	const rows = () =>
		Array.from(container.current?.querySelectorAll<HTMLElement>(ROW) ?? []);
	const focused = () =>
		document.activeElement instanceof Element
			? document.activeElement.closest<HTMLElement>(ROW)
			: null;

	const step = (by: 1 | -1) => () => {
		const all = rows();
		if (all.length === 0) return;
		const at = all.indexOf(focused() as HTMLElement);
		const next =
			at === -1
				? by === 1
					? 0
					: all.length - 1
				: Math.min(Math.max(at + by, 0), all.length - 1);
		const row = all[next];
		if (row) focusRow(row);
	};
	useShortcut("next", step(1));
	useShortcut("prev", step(-1));
	useShortcut("move", () => {
		const row = focused();
		if (row && container.current?.contains(row))
			openControl(row.querySelector<HTMLElement>(MOVE_TRIGGER));
	});

	const onProperty = (property: TaskProperty) => () => {
		const row = focused();
		if (!row || !container.current?.contains(row)) return;
		requestProperty(property);
		row.querySelector<HTMLElement>(ROW_LINK)?.click();
	};
	useShortcut("status", onProperty("status"));
	useShortcut("assign", onProperty("assign"));
	useShortcut("priority", onProperty("priority"));
	useShortcut("type", onProperty("type"));
	useShortcut("labels", onProperty("labels"));
	useShortcut("due", onProperty("due"));
}
