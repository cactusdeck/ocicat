/** Moves focus to the page heading: where it goes when the control that was used has left the page. */
export function focusHeading() {
	document.querySelector<HTMLElement>("main h1")?.focus();
}
