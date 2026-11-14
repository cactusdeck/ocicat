/**
 * Opens what a control opens, the way the keyboard would: focuses it and presses ArrowDown, which
 * every menu and select trigger answers by opening (a plain `click()` does not open them: they
 * listen for the pointer). A button that opens a popover also answers a click.
 */
export function openControl(control: HTMLElement | null | undefined) {
	if (!control || (control as HTMLButtonElement).disabled) return;
	control.focus();
	control.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "ArrowDown",
			bubbles: true,
			cancelable: true,
		}),
	);
}
