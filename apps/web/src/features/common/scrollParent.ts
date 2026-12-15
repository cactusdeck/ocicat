/**
 * The nearest ancestor of `el` that scrolls vertically (the app shell's `main`), or null when
 * the page itself is the scroller.
 */
export function scrollParent(el: Element | null): HTMLElement | null {
	for (let node = el?.parentElement; node; node = node.parentElement) {
		const { overflowY } = getComputedStyle(node);
		if (
			(overflowY === "auto" || overflowY === "scroll") &&
			node.scrollHeight > node.clientHeight
		)
			return node;
	}
	return null;
}

/** Scrolls whatever scrolls `el` by `delta` px vertically: its scroll container, else the page. */
export function scrollByWithin(el: Element | null, delta: number): void {
	const parent = scrollParent(el);
	if (parent) parent.scrollTop += delta;
	else window.scrollBy(0, delta);
}
