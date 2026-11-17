import { useMemo, useRef } from "react";

/**
 * Tells the click that ends a drag from a real click. A browser sends a click right after a drop
 * that ends on the element it started on, in the same task as the `pointerup`; a drop that ends
 * elsewhere sends none. So a drop marks its element only until the current task ends: that click
 * is swallowed, and any later click or Enter, on this element or another, works.
 */
export function useDropClick() {
	const marked = useRef<string | null>(null);
	return useMemo(
		() => ({
			/** A drag of `id` just ended. */
			dropped(id: string) {
				marked.current = id;
				setTimeout(() => {
					if (marked.current === id) marked.current = null;
				}, 0);
			},
			/** True (and forgotten) when this click on `id` is the one that ends its drag. */
			swallow(id: string) {
				if (marked.current !== id) return false;
				marked.current = null;
				return true;
			},
		}),
		[],
	);
}
