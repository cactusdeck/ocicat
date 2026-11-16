import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const ROW = "li[data-task-id]";

/**
 * A row that others move is redrawn in another place of the list, and a browser drops the focus of
 * an element that is taken out and put back. This remembers the row (or the control of it) the person
 * was on and, when `order` changes and the focus ended up nowhere, puts it back on the same row. A
 * click or a tab elsewhere forgets it: a person who went somewhere else keeps the focus there.
 */
export function useKeepRowFocus(
	container: RefObject<HTMLElement | null>,
	order: string,
) {
	const last = useRef<{
		taskId: string;
		own: boolean;
		selector: string;
	} | null>(null);
	useEffect(() => {
		const onFocusIn = (event: FocusEvent) => {
			const target = event.target as Element | null;
			const row = target?.closest<HTMLElement>(ROW);
			if (!row || !container.current?.contains(row) || !target) {
				last.current = null;
				return;
			}
			const own = target === row;
			last.current = {
				taskId: row.dataset.taskId ?? "",
				own,
				selector: own
					? ""
					: target.hasAttribute("data-move-trigger")
						? "[data-move-trigger]"
						: "a[data-task-link]",
			};
		};
		const forget = (event: Event) => {
			const target = event.target as Element | null;
			if (!target?.closest(ROW)) last.current = null;
		};
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("pointerdown", forget, true);
		return () => {
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("pointerdown", forget, true);
		};
	}, [container]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the order changes
	useLayoutEffect(() => {
		const remembered = last.current;
		const active = document.activeElement;
		if (!remembered || (active && active !== document.body)) return;
		const row = container.current?.querySelector<HTMLElement>(
			`li[data-task-id="${remembered.taskId}"]`,
		);
		const target = remembered.own
			? row
			: row?.querySelector<HTMLElement>(remembered.selector);
		target?.focus();
	}, [container, order]);
}
