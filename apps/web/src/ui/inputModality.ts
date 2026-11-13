import type { KeyboardEvent, PointerEvent } from "react";

/**
 * Radix menus and selects move real focus to the item under the pointer, so `:focus-visible`
 * cannot tell keyboard navigation from hover. These props mark the popup with the last input
 * kind (`data-modality="keyboard" | "pointer"`) so CSS can draw the focus ring for the keyboard only.
 */
let lastInputWasKeyboard = false;
if (typeof document !== "undefined") {
	document.addEventListener(
		"keydown",
		() => {
			lastInputWasKeyboard = true;
		},
		true,
	);
	for (const type of ["pointerdown", "pointermove"]) {
		document.addEventListener(
			type,
			() => {
				lastInputWasKeyboard = false;
			},
			true,
		);
	}
}

export const modalityProps = {
	/** Opened with the keyboard? Then the first highlighted item already shows its ring. */
	ref(el: HTMLElement | null) {
		if (el) el.dataset.modality = lastInputWasKeyboard ? "keyboard" : "pointer";
	},
	onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
		e.currentTarget.dataset.modality = "keyboard";
	},
	onPointerMoveCapture(e: PointerEvent<HTMLElement>) {
		e.currentTarget.dataset.modality = "pointer";
	},
};
