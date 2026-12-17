import { useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

const media = () =>
	typeof window !== "undefined" && typeof window.matchMedia === "function"
		? window.matchMedia(QUERY)
		: null;

function subscribe(onChange: () => void) {
	const list = media();
	list?.addEventListener?.("change", onChange);
	return () => list?.removeEventListener?.("change", onChange);
}

/** Whether the person asked for less motion, followed live (the system setting can change). */
export function useReducedMotion(): boolean {
	return useSyncExternalStore(
		subscribe,
		() => media()?.matches ?? false,
		() => false,
	);
}
