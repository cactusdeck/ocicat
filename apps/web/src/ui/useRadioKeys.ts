import { type KeyboardEvent, useRef } from "react";

/**
 * Arrow-key behaviour of a radiogroup with roving tabindex: Right/Down select the next
 * option, Left/Up the previous one (both wrap), Home/End the first/last one, and focus follows
 * the selection. Keys pressed with Alt, Ctrl, Meta or Shift are the browser's (history, selection).
 */
export function useRadioKeys<T extends string>(
	values: readonly T[],
	value: T,
	onChange: (next: T) => void,
) {
	const group = useRef<HTMLDivElement>(null);
	function onKeyDown(event: KeyboardEvent) {
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
			return;
		const at = values.indexOf(value);
		let target: number;
		if (event.key === "Home") target = 0;
		else if (event.key === "End") target = values.length - 1;
		else if (event.key === "ArrowRight" || event.key === "ArrowDown")
			target = (at + 1) % values.length;
		else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
			target = (at - 1 + values.length) % values.length;
		else return;
		event.preventDefault();
		const next = values[target];
		if (next === undefined) return;
		onChange(next);
		group.current
			?.querySelectorAll<HTMLElement>('[role="radio"]')
			[target]?.focus();
	}
	return { group, onKeyDown };
}
