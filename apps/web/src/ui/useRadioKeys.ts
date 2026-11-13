import { type KeyboardEvent, useRef } from "react";

/**
 * Arrow-key behaviour of a radiogroup with roving tabindex: Right/Down select the next
 * option, Left/Up the previous one (both wrap), and focus follows the selection.
 */
export function useRadioKeys<T extends string>(
	values: readonly T[],
	value: T,
	onChange: (next: T) => void,
) {
	const group = useRef<HTMLDivElement>(null);
	function onKeyDown(event: KeyboardEvent) {
		const step =
			event.key === "ArrowRight" || event.key === "ArrowDown"
				? 1
				: event.key === "ArrowLeft" || event.key === "ArrowUp"
					? -1
					: 0;
		if (step === 0) return;
		event.preventDefault();
		const at = values.indexOf(value);
		const next = values[(at + step + values.length) % values.length];
		if (next === undefined) return;
		onChange(next);
		group.current
			?.querySelectorAll<HTMLElement>('[role="radio"]')
			[values.indexOf(next)]?.focus();
	}
	return { group, onKeyDown };
}
