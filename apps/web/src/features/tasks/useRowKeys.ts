import { type RefObject, useEffect } from "react";

/** Marks the link of a row that the arrows move between. */
export const ROW_LINK = "a[data-task-link]";

/**
 * Arrow up and down move the focus between the task rows inside `listRef` (across groups, in
 * the order they are on screen), Home and End go to the first and the last; Enter follows the
 * link as it always does. ArrowDown on a group's header goes to its first row. Nothing happens with Ctrl, Alt, Meta or Shift held, or when the focus
 * is on anything but a row link.
 */
export function useRowKeys(listRef: RefObject<HTMLElement | null>) {
	useEffect(() => {
		const container = listRef.current;
		if (!container) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
				return;
			if (event.isComposing) return;
			const target = event.target as Element | null;
			const current = target?.closest(ROW_LINK);
			if (!current) {
				// A group header goes down into its own first row.
				if (event.key !== "ArrowDown" || !target?.closest("h2")) return;
				const first = target
					.closest("section")
					?.querySelector<HTMLElement>(ROW_LINK);
				if (!first) return;
				event.preventDefault();
				first.focus();
				return;
			}
			const rows = Array.from(
				container.querySelectorAll<HTMLElement>(ROW_LINK),
			);
			const at = rows.indexOf(current as HTMLElement);
			let next: number;
			switch (event.key) {
				case "ArrowDown":
					next = Math.min(at + 1, rows.length - 1);
					break;
				case "ArrowUp":
					next = Math.max(at - 1, 0);
					break;
				case "Home":
					next = 0;
					break;
				case "End":
					next = rows.length - 1;
					break;
				default:
					return;
			}
			event.preventDefault();
			rows[next]?.focus();
		};
		container.addEventListener("keydown", onKeyDown);
		return () => container.removeEventListener("keydown", onKeyDown);
	}, [listRef]);
}
