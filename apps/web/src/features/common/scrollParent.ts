/**
 * The nearest ancestor of `el` that scrolls vertically (the app shell's `main`), or null when
 * the page itself is the scroller (an ancestor that scrolls, even if it has nothing to scroll yet).
 */
export function scrollParent(el: Element | null): HTMLElement | null {
	for (let node = el?.parentElement; node; node = node.parentElement) {
		const { overflowY } = getComputedStyle(node);
		if (overflowY === "auto" || overflowY === "scroll") return node;
	}
	return null;
}

/**
 * The `root` for an IntersectionObserver that watches `el` inside the app: the box that scrolls
 * it. Against the window (`null`) a scroll box clips the element and `rootMargin` does nothing,
 * so a "load before it is seen" margin only works with the box as root.
 */
export const observerRoot = scrollParent;

/** Scrolls whatever scrolls `el` by `delta` px vertically: its scroll container, else the page. */
export function scrollByWithin(el: Element | null, delta: number): void {
	const parent = scrollParent(el);
	if (parent) parent.scrollTop += delta;
	else window.scrollBy(0, delta);
}
